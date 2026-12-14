// The go-live script, tools/land.ps1, run for real in Windows PowerShell against made-up things only (the world: test/landWorld.mjs).
// B1595 (2026-11-28): every real run but the core of test/landScript.test.mjs (that one runs in every go-live): the branch clean-up,
// the gate's refusals and clock, the landing lock, the debugger checks, the board starts and restarts, the junction, the settings, the
// rollback's corners, the sweep. The one file that not every go-live runs: only one that changes the go-live code (the script, its
// fixtures, this world, the test tools), and the daily run (src/goliveFiles.mjs).
// B1773 (2026-12-05), what a test limit bites on (probed, node 24.19): --test-timeout (tools/test.mjs TEST_TIMEOUT_MS, 10 minutes) fails a
// single case that has no timeout of its own, never a describe or this file's process; each real run here has its own (LONG, 400 s). So
// this file's 1236 s of 2026-11-30 and 599 s of 2026-12-05 failed nothing. Its time counts because it is most of its go-live's main run,
// which has a limit of its own (land.ps1 gateMinutes). The target is under 5 minutes for the file and each part of it. The cases share one
// thread: a synchronous child call in one stops all of them (see test/landWorld.mjs), which held back the runs at once more than the PC did.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { cp, rm } from 'node:fs/promises'
import { get } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { describe } from 'node:test'

import { excusedOwed } from '../src/goliveExcused.mjs'
import { LAND_TEST } from '../src/goliveFiles.mjs'
import { failingFiles, hhmm } from '../src/landing.mjs'
import { HAND_OFF_LABEL } from '../tools/one-at-a-time.mjs'
import { assertCleanedUp, cleanEnv, copiedAside, boardAnswer, boardAnswers, boardState, freePort, git, lines, LONG, makeWorld, MIN, ROOT, SCRIPT, skip, sleep, endStarted, stillRuns, written } from './landWorld.mjs'
import { endRuns, runTree } from './runTree.mjs'

/** One check: files of this repository for a made-up branch, as `world.branch` takes them. */
const filesOf = (...files) => Object.fromEntries(files.map(file => [file, readFileSync(join(ROOT, file), 'utf8')]))
/** The queue tool, which the mod check goes through (the gate worktree's own copy). */
const QUEUE = filesOf('tools/one-at-a-time.mjs')
/** The test runner, which reads what a stopped run left (`--stopped`), with what it loads. */
const READER = filesOf(
  'tools/test.mjs', 'tools/openFilesReporter.mjs', 'src/landing.mjs', 'tools/one-at-a-time.mjs', 'src/goliveFiles.mjs', 'src/awakeClock.mjs', 'src/runStop.mjs', 'src/testEvents.mjs', 'src/failureMark.mjs',
  'src/pcSpeed.mjs', 'src/gitEnv.mjs', 'src/heavyRoot.mjs', 'src/fencePriority.mjs',
)

// As the test queue gives them to every test of a go-live (and of each rerun): a landing of this file must not get them, nor may a run
// of the queue it starts (landWorld's cleanEnv). Set here, so this file run by itself is the same as in a go-live.
Object.assign(process.env, { HEAVY_RUN_HELD: '1', HEAVY_RUN_PID: String(process.pid), HEAVY_RUN_PRIORITY: 'BelowNormal', HEAVY_RUN_CORES: '20', HEAVY_RUN_MASK: '0xFFFFF0' })

/** B1595, B1773: how many real runs go at once (each lane of clock cases counts as one). */
const CONCURRENCY = 8

// B1595: the real runs go several at once (each in its own world: its folders, ports and heavy-run lock), CONCURRENCY at a time.
// The cases that race a clock (the gate clock, the lock beat, a kill mid-gate, a board that drops, a slow push, a real debugger)
// run one at a time within their lane, each lane as one of those slots (concurrency 1 stated: a nested suite takes its parent's
// otherwise). B1773: two lanes, as one lane of them alone took over 5 minutes; they share no folder, port or lock.
describe('the real runs, several at once', { concurrency: CONCURRENCY }, () => {
  describe('the clock cases, lane one', { concurrency: 1 }, () => {
    test('F14: the gate\'s clock starts once its run holds the one-at-a-time slot: a gate queued for 2.5 s passes under a 1.2 s clock; the run goes first-class', LONG, async t => {
      const world = await makeWorld(t)
      world.branch('feat')
      // B1595: both boards run, so the landing restarts them warm (no come-back wait twice, then start-board: 114 s of a loaded go-live).
      await world.boards()
      world.config({ gateBoard: world.gate('board-queued-then-pass'), gateMinutes: 0.02, pollMs: 200 })
      const ran = await world.land('feat')
      assert.equal(ran.status, 0, ran.out)
      assert.match(lines(ran.out).at(-1), /^landed: feat by /)
      const [line] = world.landings()
      const log = readFileSync(line.gateLog, 'utf8')
      assert.match(log, /waiting for test in C:\/elsewhere/)
      assert.match(log, /one-at-a-time: test runs now \(waited 2 s\) first=1/, 'the gate command runs first-class in the queue')
      assert.doesNotMatch(log, /was stopped/)
    })

    test('F14: a gate that hangs after it got its slot is stopped at the clock with its whole tree, and the refusal names the timeout', LONG, async t => {
      const world = await makeWorld(t)
      world.branch('feat')
      const pidFile = join(world.root, 'child.pid')
      world.config({ gateBoard: `${world.gate('board-hang-after-start')} "${pidFile}"`, gateMinutes: 0.02, pollMs: 200 })
      const ran = await world.land('feat')
      assert.equal(ran.status, 1)
      const [line] = world.landings()
      assert.match(lines(ran.out).at(-1), new RegExp(`^refused: the gate was stopped on ${line.head.slice(0, 7)}: the gate ran longer than 1 seconds after it got its slot and was stopped; could not check: the PC was slow or a test hung; files still open: none named \\(see .*landings.*\\.log\\)$`))
      assert.deepEqual([line.result, line.kind, line.stop], ['refused', 'could-not-check', { run: 'main', by: 'limit', file: null, open: [], quietMin: null }])
      const log = readFileSync(line.gateLog, 'utf8')
      assert.match(log, /\nthe gate ran longer than 1 seconds after it got its slot and was stopped/)
      // The grandchild the gate started is gone too (the tree, not the root alone).
      const child = written(pidFile)
      await sleep(500)
      assert.equal(await stillRuns(child.pid, child.at), false, 'the gate\'s child process was killed with the tree')
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
      assertCleanedUp(world)
    })

    test('F14: a gate that writes 64 KB right after its runs-now line is still stopped at the clock: the script reads all that is new, not a tail', LONG, async t => {
      const world = await makeWorld(t)
      world.branch('feat')
      const pidFile = join(world.root, 'child.pid')
      // The queue bound is short too: a script that missed the runs-now line would end there, with another refusal.
      world.config({ gateBoard: `${world.gate('board-hang-after-noisy-start')} "${pidFile}"`, gateMinutes: 0.02, gateQueueMinutes: 0.15, pollMs: 200 })
      const ran = await world.land('feat')
      assert.equal(ran.status, 1)
      const [line] = world.landings()
      const log = readFileSync(line.gateLog, 'utf8')
      assert.ok(log.length > 65536, `the gate wrote more than a tail: ${log.length} bytes`)
      assert.match(lines(ran.out).at(-1), /^refused: the gate was stopped on [0-9a-f]{7}: the gate ran longer than 1 seconds after it got its slot and was stopped/)
      assert.doesNotMatch(log, /waited longer than/)
      assertCleanedUp(world)
    })

    test('F39: two landings a minute apart: the second refuses at once, before any gate, naming who lands what; the gate beats the lock', LONG, async t => {
      const world = await makeWorld(t)
      world.branch('feat-a', { 'a.txt': 'a\n' })
      await world.boards()
      world.config({ gateBoard: world.gate('board-slow-pass'), lockBeatSeconds: 1, pollMs: 200 })
      // F156: the gate passes only once the test writes this file (after the second refused and the beat was seen), not on a 9 s
      // timer, which a loaded PC outran: the first landing ended and removed feat-a before the second ran. 60 s without it fails the gate.
      const gateHold = join(world.root, 'gate-hold')
      world.env.GATE_HOLD = gateHold
      const first = world.land('feat-a', '-By', 'chat 3')
      const lock = join(world.data, 'landing.lock')
      const until = async (check, what) => { for (let n = 0; n < 600; n += 1) { const got = check(); if (got) return got; await new Promise(done => setTimeout(done, 100)) } throw new Error(`no ${what}`) }
      const taken = await until(() => existsSync(lock) && JSON.parse(readFileSync(lock, 'utf8')), 'landing lock')
      const logs = () => readdirSync(join(world.data, 'landings')).filter(name => name.endsWith('.log'))
      await until(() => existsSync(join(world.data, 'landings')) && logs().length === 1, 'gate log of the first landing')
      const second = await world.land('feat-a', '-By', 'chat 4')
      assert.equal(second.status, 1)
      assert.equal(lines(second.out).at(-1), `refused: chat 3 lands feat-a since ${hhmm(taken.since)}: land after it`)
      assert.equal(logs().length, 1, 'the second ran no gate')
      // Review 11: the beat comes while the gate still runs (its phase still "gate", the first landing not ended), not from the
      // beats after the gate.
      let ended = false
      first.then(() => { ended = true })
      assert.equal(taken.phase, 'gate')
      const beaten = await until(() => { try { const now = JSON.parse(readFileSync(lock, 'utf8')); return now.at !== taken.at && now.phase === 'gate' && !ended && now } catch { return false } }, 'a beat during the gate')
      assert.equal(beaten.since, taken.since, 'a beat keeps when it was taken')
      assert.equal(ended, false, 'seen while the first landing was still in its gate')
      // F156: now the gate may pass.
      writeFileSync(gateHold, 'go\n')
      const done = await first
      // F156: with the gate's log, which names a hold that never came.
      assert.equal(done.status, 0, `${done.out}\nthe gate's log: ${logs().map(name => readFileSync(join(world.data, 'landings', name), 'utf8').slice(-1500)).join('\n')}`)
      assertCleanedUp(world)
    })

    test('F39, the re-check: the landing lock says "land" before main moves (the watcher and the closers wait only for that phase)', LONG, async t => {
      const world = await makeWorld(t)
      const head = world.branch('feat')
      await world.boards()
      world.config({ gateBoard: world.gate('board-slow-pass') })
      world.env.GATE_SLOW_MS = '2000'
      const lock = join(world.data, 'landing.lock')
      const before = git(world.main, 'rev-parse', 'HEAD')
      // B1773: main's own ref file, not git: a git call every 20 ms held the thread the other cases share.
      const mainNow = () => readFileSync(join(world.main, '.git', 'refs', 'heads', 'main'), 'utf8').trim()
      assert.equal(mainNow(), before)
      const phaseNow = () => { try { return JSON.parse(readFileSync(lock, 'utf8')).phase ?? 'none' } catch { return 'none' } }
      const seen = { gate: false, atMove: null }
      let watching = true
      const watch = (async () => {
        while (watching && seen.atMove === null) {
          if (phaseNow() === 'gate') seen.gate = true
          // main first, then the lock: once main has moved, the lock read after it must already say "land".
          if (mainNow() !== before) seen.atMove = phaseNow()
          await new Promise(done => setTimeout(done, 20))
        }
      })()
      const ran = await world.land('feat')
      watching = false
      await watch
      assert.equal(ran.status, 0, ran.out)
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
      assert.equal(seen.gate, true, 'the lock said "gate" while the gate ran')
      assert.equal(seen.atMove, 'land', 'the lock said "land" by the time main had moved')
    })

  })

  describe('the clock cases, lane two', { concurrency: 1 }, () => {
    test('F39: a land.ps1 killed mid-gate frees the landing lock at once: the next landing breaks it and lands', LONG, async t => {
      const world = await makeWorld(t)
      const head = world.branch('feat-a', { 'a.txt': 'a\n' })
      await world.boards()
      world.config({ gateBoard: world.gate('board-slow-pass'), lockBeatSeconds: 1, pollMs: 200 })
      world.env.GATE_SLOW_MS = '6000'
      const first = world.land('feat-a', '-By', 'chat 3')
      const lock = join(world.data, 'landing.lock')
      const until = async (check, what) => { for (let n = 0; n < 600; n += 1) { const got = check(); if (got) return got; await new Promise(done => setTimeout(done, 100)) } throw new Error(`no ${what}`) }
      const taken = await until(() => existsSync(lock) && JSON.parse(readFileSync(lock, 'utf8')), 'landing lock')
      // The lock names land.ps1's own process: killed as a chat's cut call or a crash would end it, mid-gate.
      process.kill(taken.pid)
      await first
      // Its gate ends by itself a few seconds later; then the next landing. B1595: waited for by its summary in the gate's log (then a
      // short grace for its process to end) instead of a fixed 8 s; the 8 s stay the bound for a gate that never started.
      const logs = join(world.data, 'landings')
      const gateDone = () => existsSync(logs) && readdirSync(logs).some(file => readFileSync(join(logs, file), 'utf8').includes('ℹ cancelled 0'))
      for (const end = Date.now() + 8000; Date.now() < end && !gateDone();) await sleep(200)
      if (gateDone()) await sleep(1500) // real time on purpose: a grace for the cut gate's process to end after its summary; nothing names its pid
      world.config({ gateBoard: world.gate('board-pass'), lockBeatSeconds: 1, pollMs: 200 })
      const second = await world.land('feat-a', '-By', 'chat 4')
      assert.equal(second.status, 0, second.out)
      assert.ok(lines(second.out).includes(`broke a stale landing lock of chat 3 (feat-a, since ${hhmm(taken.since)}: its landing is gone)`), second.out)
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    })

    test('a real debugger on a real board process: refused while a client is connected, a note and a landing when none is', LONG, async t => {
      const world = await makeWorld(t, { live: true })
      const inspector = await freePort()
      world.branch('feat')
      const child = await world.board(world.main, world.ports[0], { nodeArgs: [`--inspect=127.0.0.1:${inspector}`] })
      await world.board(world.trial, world.ports[1])
      // A plain request that closes its connection: a kept-alive one would look like a client of the inspector.
      const listed = await new Promise((done, fail) => {
        get(`http://127.0.0.1:${inspector}/json/list`, { agent: false, headers: { connection: 'close' } }, reply => {
          let body = ''
          reply.on('data', chunk => { body += chunk })
          reply.on('end', () => done(JSON.parse(body)))
        }).on('error', fail)
      })
      const client = new WebSocket(listed[0].webSocketDebuggerUrl)
      await new Promise((done, fail) => {
        client.onopen = done
        client.onerror = () => fail(new Error('the debugger client did not connect'))
      })
      const refused = await world.land('feat', '-By', 'chat 3')
      assert.equal(refused.status, 1, refused.out)
      const said = lines(refused.out).at(-1)
      assert.ok(said.startsWith(`refused: a debugger is attached to the ${world.ports[0]} board's child (pid ${child.pid}, inspector port ${inspector}, client pid ${process.pid} `), said)
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
      client.close()
      await sleep(1500) // real time on purpose: the closed debugger's connection must be gone before land.ps1 looks for it
      const head = git(world.main, 'rev-parse', 'refs/heads/feat')
      const landed = await world.land('feat', '-By', 'chat 3')
      assert.equal(landed.status, 0, landed.out)
      assert.ok(lines(landed.out).some(line => line === `note: an inspector listens on ${inspector} at the ${world.ports[0]} board's child (pid ${child.pid}); no client is attached, going on`), landed.out)
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
      assert.equal((await boardAnswer(world.ports[0])).commit, head.slice(0, 7))
    })

    test('a board that drops right after the fast-forward (its own self-update) is waited for and comes back by itself: landed, no start-board, no restart asked', LONG, async t => {
      const world = await makeWorld(t)
      const head = world.branch('feat')
      await world.boards({ args: ['--drop-after-move', '6'] })
      const ran = await world.land('feat')
      assert.equal(ran.status, 0, ran.out)
      const out = lines(ran.out)
      assert.ok(out.includes(`note: the board on ${world.ports[0]} does not answer: waiting up to 20 s for it to come back by itself`), ran.out)
      assert.ok(out.includes(`note: the board on ${world.ports[0]} runs ${head.slice(0, 7)} already (it restarted itself)`), ran.out)
      assert.ok(!out.some(line => line.includes('start-board.mjs')), ran.out)
      assert.equal(existsSync(join(world.main, 'data', 'restarts.log')), false, 'the main board was not asked to restart: it came back by itself')
      assert.equal(world.landings()[0].result, 'landed')
      assertCleanedUp(world)
    })

    test('a push that times out but landed is found out with git ls-remote and the landing goes on', LONG, async t => {
      const world = await makeWorld(t)
      const head = world.branch('feat')
      await world.boards()
      // B1575: the push must reach the remote's ref update before its timeout, so the timeout has room under load (3 s did not: the
      // push was stopped before origin took the head, and the landing was refused); the hook outlasts it and is stopped with the push.
      world.slowRemote(60)
      world.config({ pushTimeoutSeconds: 15 })
      const ran = await world.land('feat')
      assert.equal(ran.status, 0, ran.out)
      assert.ok(lines(ran.out).some(line => /^note: the push to origin said it failed \(timed out after 15 s\), but origin\/main has [0-9a-f]{7}: going on$/.test(line)), ran.out)
      assert.equal(git(world.remote, 'rev-parse', 'main'), head)
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
      for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, head.slice(0, 7))
      assert.equal(world.landings()[0].result, 'landed')
    })
  })

  // 2026-11-09, the person: "i want workers to be able to clean up after them selves" (Worker 5 had to ask for the delete of its remote
  // branch: a chat may not `git push --delete`). Mutants: the delete after the landing skipped (feat stays on the remote); the sweep
  // skipped (old-merged stays); the merge check of the sweep forced true (old-ahead is deleted).
  test('a landed branch goes from the remote; one checked out in a worktree is kept locally; the sweep deletes landed leftovers that are fully merged, keeps the rest and never main', LONG, async t => {
    const world = await makeWorld(t, { live: true })
    const head = world.branch('feat')
    git(world.main, 'push', '-q', 'origin', 'feat')
    // The worker's own worktree still has feat checked out: the local branch stays, with the why.
    git(world.main, 'worktree', 'add', '-q', join(world.root, 'wt-feat'), 'feat')
    // Leftovers on the remote, each listed as landed before: old-merged is at main's head (fully merged), old-ahead has a commit of
    // its own; not-landed is fully merged but no landing lists it; main is listed (a made-up line) and never touched.
    git(world.main, 'push', '-q', 'origin', 'main:refs/heads/old-merged')
    const ahead = world.branch('old-ahead')
    git(world.main, 'push', '-q', 'origin', 'old-ahead')
    git(world.main, 'branch', '-D', 'old-ahead')
    git(world.main, 'push', '-q', 'origin', 'main:refs/heads/not-landed')
    mkdirSync(world.data, { recursive: true })
    const landedLine = branch => JSON.stringify({ at: '2026-11-08T20:00:00.000Z', by: 'Worker 5', branch, head: world.before, before: world.before, after: world.before, trial: world.before, result: 'landed', why: null, boards: [], cold: false, gateLog: null })
    writeFileSync(join(world.data, 'landings.jsonl'), [landedLine('old-merged'), landedLine('old-ahead'), landedLine('main'), JSON.stringify({ ...JSON.parse(landedLine('refused-one')), result: 'refused' })].join('\n') + '\n')
    await world.boards()
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 0, ran.out)
    const out = lines(ran.out)
    const remoteBranches = git(world.remote, 'branch', '--list', '--format=%(refname:short)').split('\n').map(one => one.trim()).filter(Boolean).sort()
    assert.deepEqual(remoteBranches, ['main', 'not-landed', 'old-ahead'], 'feat and old-merged are gone; the unmerged, the unlisted and main stay')
    assert.equal(git(world.remote, 'rev-parse', 'old-ahead'), ahead, 'the unmerged branch is untouched')
    assert.equal(git(world.main, 'rev-parse', 'feat'), head, 'the local branch checked out in a worktree stays')
    assert.ok(out.includes('note: swept the landed branch old-merged from origin: every commit of it is on main'), ran.out)
    assert.ok(out.includes('note: the landed branch old-ahead is kept on origin: not fully merged into main'), ran.out)
    assert.ok(out.some(line => line.startsWith(`branch feat: removed from origin; kept locally: checked out in ${join(world.root, 'wt-feat').replace(/\\/g, '/')}`)), ran.out)
    const line = world.landings().at(-1)
    assert.deepEqual([line.result, line.branches.swept, line.branches.kept, line.branches.landed.remote], ['landed', ['old-merged'], ['old-ahead (not fully merged into main)'], 'removed'])
    assert.match(line.branches.landed.local, /^kept: checked out in /)
    // The worktree of the test is the worker's, not a gate's: everything else of the run is cleaned up.
    assert.deepEqual(readdirSync(world.tmp), [])
    assert.equal(world.worktrees(), 2)
    assert.equal(existsSync(join(world.data, 'landing.lock')), false)
  })

  test('a failing gate is refused: its log is named, and the temporary worktree and its junction are gone', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    const was = await boardAnswers(world)
    world.config({ gateBoard: world.gate('board-fail') })
    const ran = await world.land('feat')
    // B1773 (it failed once under load and left no words): every failure here carries what land.ps1 and the gate said.
    const [line] = world.landings()
    const gateSaid = line?.gateLog && existsSync(line.gateLog) ? readFileSync(line.gateLog, 'utf8') : 'none'
    const said = `\nland.ps1 (status ${ran.status}) said:\n${ran.out}\nthe gate log:\n${gateSaid}`
    assert.equal(ran.status, 1, said)
    assert.match(lines(ran.out).at(-1), new RegExp(`^refused: the gate failed on ${line?.head.slice(0, 7)} \\(full run at a priority it did not report\\): the summary says fail 2 \\(see .*landings.*\\.log\\)$`), said)
    assert.equal(existsSync(line.gateLog), true, `the log is there${said}`)
    const log = readFileSync(line.gateLog, 'utf8')
    assert.match(log, /node_modules marker: present/, `the gate saw the junction${said}`)
    assert.match(log, /\u2139 fail 2/, said)
    assert.equal(line.result, 'refused', said)
    assert.equal(line.after, null, said)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before, said)
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before, said)
    assert.deepEqual(await boardAnswers(world), was, `the boards answer as before (before: ${JSON.stringify(was)})${said}`)
    assertCleanedUp(world, said)
  })

  test('a gate with no summary line is refused, even when the command ended with 0', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    world.config({ gateBoard: world.gate('no-summary') })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1)
    assert.match(lines(ran.out).at(-1), /^refused: the gate failed on [0-9a-f]{7} \(full run at a priority it did not report\): no summary line in the output/)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assertCleanedUp(world)
  })

  test('the mod gate runs only when the branch touches mods/workers/, and a failing one is refused', LONG, async t => {
    const world = await makeWorld(t)
    await world.boards()
    const head = world.branch('mod-change', { 'mods/workers/note.txt': 'the mod changed\n', ...QUEUE })
    const landed = await world.land('mod-change', '-By', 'chat 3')
    assert.equal(landed.status, 0, landed.out)
    const log = readFileSync(world.landings()[0].gateLog, 'utf8')
    assert.match(log, /===== mod gate: node .*gate\.mjs"? mod-pass =====/)
    assert.match(log, /^ 0 fail$/m)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    // A second branch whose mod gate fails.
    world.branch('mod-break', { 'mods/workers/note.txt': 'broken\n' })
    world.config({ gateMod: world.gate('mod-fail') })
    const refused = await world.land('mod-break')
    assert.equal(refused.status, 1)
    assert.match(lines(refused.out).at(-1), /^refused: the mod gate failed on [0-9a-f]{7}: the summary says fail 3 \(see /)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head, 'main stays where the first landing left it')
    assertCleanedUp(world)
  })

  // Mutants: each run's lines not kept or not read, one for another run's, the quiet time not read, always could-not-check, always own-gate. F135: what
  // was open is read from the lines after the stop.
  test('One check: a main run that is stopped is own-gate when it hung in the change\'s own files only (5 minutes without a file that ended, or a stall), else could-not-check; the line says which run and its open files', LONG, async t => {
    const world = await makeWorld(t)
    await world.boards()
    world.branch('feat', { 'test/own.test.mjs': 'x\n', ...READER })
    const land = async (mode, quietMs, open) => {
      world.config({ gateBoard: `${world.gate(mode)} ${quietMs} ${open}`, ...(mode.startsWith('board-hang-') ? { gateMinutes: 0.02 } : {}), pollMs: 200 })
      const ran = await world.land('feat')
      assert.equal(ran.status, 1, ran.out)
      const line = world.landings().at(-1)
      return { last: lines(ran.out).at(-1), kind: line.kind, stop: line.stop }
    }
    const own = await land('board-hang-open', 300000, 'test/own.test.mjs')
    assert.match(own.last, /^refused: the gate was stopped on [0-9a-f]{7}: the gate ran longer than 1 seconds .*; a test of the change hung: the change touches every file still open \(test\/own\.test\.mjs\), and no test or test file had ended for 5 minutes \(see /)
    assert.deepEqual([own.kind, own.stop], ['own-gate', { run: 'main', by: 'limit', file: null, open: ['test/own.test.mjs'], quietMin: 5 }])
    const early = await land('board-hang-open', 299999, 'test/own.test.mjs')
    assert.deepEqual([early.kind, early.stop], ['could-not-check', { run: 'main', by: 'limit', file: null, open: ['test/own.test.mjs'], quietMin: 4 }])
    const both = await land('board-hang-open', 300000, 'test/own.test.mjs,test/work/b.test.mjs')
    assert.match(both.last, /could not check: the PC was slow or a test hung; files still open: test\/own\.test\.mjs, test\/work\/b\.test\.mjs \(see /)
    assert.equal(both.kind, 'could-not-check')
    // F135: after the stop, the run's lines say that the other file ended, so by them only the change's own would be open.
    world.env.GATE_LATE_FILE = join(world.root, 'late.txt')
    const late = await land('board-hang-late', 300000, 'test/work/b.test.mjs,test/own.test.mjs')
    assert.equal(readFileSync(world.env.GATE_LATE_FILE, 'utf8'), 'late', 'that line was written after the stop')
    assert.deepEqual([late.kind, late.stop], ['could-not-check', { run: 'main', by: 'limit', file: null, open: ['test/work/b.test.mjs', 'test/own.test.mjs'], quietMin: 5 }], late.last)
    const stalled = await land('board-stall-open', 0, 'test/own.test.mjs')
    assert.deepEqual([stalled.kind, stalled.stop.by], ['own-gate', 'stall'])
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assertCleanedUp(world)
  })

  // Mutants: the reruns have the main run's limit, no limit, or go on after a stop; a stop of one is the change's fault, or the PC's.
  test('One check: the reruns alone have a limit of their own: one that hangs past it ends them as could-not-check, and its file is named', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    world.config({ gateBoard: world.gate('board-fail-files'), gateFile: `${world.gate('board-hang-after-start')} "${join(world.root, 'child.pid')}" {file}`, rerunMinutes: 0.02, pollMs: 200 })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    assert.match(lines(ran.out).at(-1), /^refused: the rerun alone of test\/alpha\.test\.mjs was stopped on [0-9a-f]{7}: the gate ran longer than 1 seconds \(all reruns together\) after it got its slot and was stopped; could not check: the PC was slow or a test hung; files still open: test\/alpha\.test\.mjs \(see /)
    const [line] = world.landings()
    assert.deepEqual([line.kind, line.stop], ['could-not-check', { run: 'rerun', by: 'limit', file: 'test/alpha.test.mjs', open: ['test/alpha.test.mjs'], quietMin: null }])
    assert.doesNotMatch(readFileSync(line.gateLog, 'utf8'), /rerun alone: test\/beta/)
    assertCleanedUp(world)
  })

  /** A world for a test that also fails on main: main has a guard list, a helper and `files`, and `plan(files, change)` says what each run of a file does. */
  const compareWorld = async (t, files = {}) => {
    const world = await makeWorld(t)
    world.mainHas({
      'test/guard-files.json': JSON.stringify({ files: ['test/guard.test.mjs'] }), 'test/guard.test.mjs': '// a made-up guard test\n',
      'test/kit.mjs': Array.from({ length: 12 }, (_, n) => `export const part${n} = ${n}\n`).join(''), ...files,
    })
    await world.boards()
    const plan = join(world.root, 'plan.json')
    world.plan = (files, change = 'feature.txt') => {
      rmSync(`${plan}.log`, { force: true })
      writeFileSync(plan, JSON.stringify({ change, files }))
    }
    world.ran = () => (existsSync(`${plan}.log`) ? readFileSync(`${plan}.log`, 'utf8').split('\n').slice(0, -1).map(line => JSON.parse(line)) : [])
    world.compare = (changes = {}) => world.config({
      gateBoard: `${world.gate('board-fail-files')} --priority=below-normal`, gateGuards: world.gate('board-pass'), gateFile: `${world.gate('compare')} "${plan}" {file} --priority=normal`, ...changes,
    })
    world.compare()
    return world
  }
  const [ALPHA, BETA] = ['test/alpha.test.mjs', 'test/beta.test.mjs']
  const whichOf = ran => ran.map(one => `${one.file} ${one.which}`)

  // Mutants: main's run in the change's worktree, at the branch's head, or in a new worktree for each file; no owner beside it, or no link; another
  // place in the queue; the notes not in the landings line; no heading of its own; a worktree left behind; no note of what was excused.
  test('A test that also fails on main: the go-live lands, with main run in a worktree of its own, once made; another file passes in its last try; the landings line, the notes and the log say which', LONG, async t => {
    const world = await compareWorld(t)
    const head = world.branch('feat')
    world.plan({ [ALPHA]: { alone: ['a'], main: ['b', 'a'] }, [BETA]: { alone: ['b'], main: [], last: [] } })
    const ran = await world.land('feat')
    assert.equal(ran.status, 0, ran.out)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    const runs = world.ran()
    assert.deepEqual(whichOf(runs), [`${ALPHA} alone`, `${ALPHA} main`, `${BETA} alone`, `${BETA} main`, `${BETA} last`])
    assert.ok(runs.every(one => /[\\/]land-gate-[0-9a-f]{8}$/.test(one.cwd) && one.owner && one.linked), JSON.stringify(runs))
    assert.deepEqual([...new Set(runs.map(one => `${one.first} ${one.cameAt}`))].length, 1, 'all at the gate\'s place')
    assert.match(runs[0].cameAt, /^\d{13}$/)
    const folders = which => [...new Set(runs.filter(one => (one.which === 'main') === which).map(one => one.cwd))]
    assert.deepEqual([folders(true).length, folders(false).length], [1, 1])
    assert.notEqual(folders(true)[0], folders(false)[0])
    const [line] = world.landings()
    assert.deepEqual([line.result, line.kind, line.stop], ['landed', 'landed', null])
    assert.deepEqual(line.excused, [{ file: ALPHA, cases: [['group', 'a']], main: world.before }])
    assert.deepEqual(line.lastTry, [{ file: BETA, ok: true }])
    const out = lines(ran.out)
    assert.ok(out.includes(`note: not this change's fault: ${ALPHA}: 'group > a' also fails on main ${world.before.slice(0, 8)}`), ran.out)
    assert.ok(out.includes(`note: ${BETA}: it passed in the last try (it passes on main)`), ran.out)
    assert.ok(out.includes('note: 2 test file(s) failed (full run at below normal priority): 0 passed alone, 1 passed in the last try, 1 also failed on main: the gate counts as passed'), ran.out)
    const log = readFileSync(line.gateLog, 'utf8')
    for (const note of out.filter(one => one.startsWith("note: not this change's fault") || one.includes('it passed in the last try ('))) assert.ok(log.includes(`\n${note}\r\n`), `${note}: ${log}`)
    assert.deepEqual(line.failing, [])
    const main = world.before.slice(0, 7)
    assert.deepEqual(log.match(/^===== .+ =====/gm), [`rerun alone: ${ALPHA}`, `on main ${main}: ${ALPHA}`, `rerun alone: ${BETA}`, `on main ${main}: ${BETA}`, `last try: ${BETA}`].map(words => `===== ${words} =====`))
    assert.deepEqual([...log.matchAll(/^teardown: the junction is gone .*; (.+) is removed\r?$/gm)].map(one => one[1]), ["main's worktree", 'the gate worktree'])
    assertCleanedUp(world)
  })

  // Mutants: own-gate only for the first file, or lost to a pc-fault; the reruns go on after an own-gate; the last try's result left out of the line;
  // what main said left out of the refusal; the change or the guard list not given to the decision; a moved helper only under its new name
  // (git's renames); git's quotes left on.
  test('A test that does not fail the same on main refuses after its last try and says what main said; a failure of the PC lets the next file go on, so its own failure wins; a changed or moved helper, or a fixture with another letter in its name, is never compared', LONG, async t => {
    const world = await compareWorld(t)
    world.branch('feat')
    world.plan({ [ALPHA]: { alone: ['late a'], main: [], last: ['late a'] }, [BETA]: { alone: ['b'], main: ['c'], last: ['b'] } })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    assert.deepEqual(whichOf(world.ran()), [ALPHA, BETA].flatMap(file => ['alone', 'main', 'last'].map(which => `${file} ${which}`)))
    const last = lines(ran.out).at(-1)
    assert.ok(last.includes(`rerun alone at normal priority: ${ALPHA} failed again (the command ended with code 1): it failed again alone and in the last try; it passes on main; failing: 'group > late a'; rerun alone`), last)
    assert.ok(last.includes(`${BETA} failed again (the summary says fail 1): it failed again alone and in the last try; main does not fail 'group > b' (it fails 'group > c'); failing: 'group > b' (see `), last)
    const refused = world.landings().at(-1)
    assert.deepEqual([refused.result, refused.kind, refused.excused, refused.lastTry], ['refused', 'own-gate', [], [{ file: ALPHA, ok: false }, { file: BETA, ok: false }]])
    assert.deepEqual(refused.failing, [ALPHA, BETA])
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assertCleanedUp(world)
    // Its own failure ends it: the next file does not run.
    world.plan({ [ALPHA]: { alone: ['a'], main: [], last: ['a'] } })
    assert.equal((await world.land('feat')).status, 1)
    assert.deepEqual(whichOf(world.ran()), ['alone', 'main', 'last'].map(which => `${ALPHA} ${which}`))
    assert.equal(world.landings().at(-1).kind, 'own-gate')
    // Never compared: one run of the file, and no worktree on main.
    world.branch('helper', { 'feature.txt': 'helper\n', 'test/helper.mjs': 'export const x = 1\n' })
    world.plan({ [ALPHA]: { alone: ['a'] } })
    const never = await world.land('helper')
    assert.ok(lines(never.out).at(-1).includes('it failed again alone, and it is not compared with main: the change touches test/helper.mjs, which any test may use; failing: \'group > a\''), never.out)
    assert.deepEqual(whichOf(world.ran()), [`${ALPHA} alone`])
    assert.deepEqual([world.landings().at(-1).lastTry, world.landings().at(-1).failing], [[], [ALPHA]])
    // A helper that moved away, unchanged: its old path is the one that counts.
    git(world.main, 'switch', '-q', '-c', 'moved')
    mkdirSync(join(world.main, 'src'), { recursive: true })
    git(world.main, 'mv', 'test/kit.mjs', 'src/kit.mjs')
    writeFileSync(join(world.main, 'feature.txt'), 'moved\n')
    git(world.main, 'add', '-A')
    git(world.main, 'commit', '-q', '-m', 'the helper moves')
    git(world.main, 'switch', '-q', 'main')
    world.branch('quoted', { 'feature.txt': 'quoted\n', 'fixtures/café.json': '{}\n' })
    for (const [branch, touched] of [['moved', 'test/kit.mjs'], ['quoted', 'fixtures/café.json']]) {
      world.plan({ [ALPHA]: { alone: ['a'] } })
      assert.equal((await world.land(branch)).status, 1)
      const line = world.landings().at(-1)
      assert.ok(line.why.includes(`it is not compared with main: the change touches ${touched}, which any test may use`), line.why)
      assert.deepEqual([line.branch, whichOf(world.ran()), line.lastTry], [branch, [`${ALPHA} alone`], []])
    }
    assertCleanedUp(world)
  })

  // The small check. Mutant: daily-own without the notes of the reruns.
  test("The go-live script's own test, excused as it also fails on main, gives that go-live no daily result, so the next one makes the daily run", LONG, async t => {
    const world = await compareWorld(t, { [LAND_TEST]: '// the made-up test of the go-live script\n' })
    world.branch('feat', { 'feature.txt': 'feat\n', 'tools/remove-task-folder.mjs': '// changed\n' })
    world.compare({ gateBoard: world.gate('board-fail-own') })
    world.plan({ [LAND_TEST]: { alone: ['c'], main: ['c'] } })
    const ran = await world.land('feat')
    assert.equal(ran.status, 0, ran.out)
    const line = world.landings().at(-1)
    assert.deepEqual([line.excused.map(one => one.file), line.daily, line.failing], [[LAND_TEST], null, []])
    assert.doesNotMatch(readFileSync(line.gateLog, 'utf8'), /^daily run: /m)
    // The next one has nothing of its own for it, so it runs the file by itself.
    world.branch('next', { 'next.txt': 'next\n' })
    world.compare({ gateBoard: world.gate('board-pass') })
    assert.equal((await world.land('next')).status, 0)
    const { own, result } = world.landings().at(-1).daily
    assert.deepEqual([own, result], [false, 'green'])
    assertCleanedUp(world)
  })

  // F132: real test files, run by the real tools/test.mjs, and a change of only the code they test. Until F132 the first go-live landed: the assertion
  // prints "cancelled 0", so its failure counted as node's own timeout, and main timed out. Main's own wait (as our board tests have it; no list of
  // words would know them all) excuses nothing either, while 'old' is the very same failure there. Mutants: the words on the change make it late,
  // any error on main is sure, the place or the values not compared.
  test('F132: a real failure that says "cancelled" is not excused by a timeout on main, nor any real failure by a wait of its own there that was not over in time; the go-live is refused for its tests, says why, and main stays', LONG, async t => {
    const file = (name, body) => `import assert from 'node:assert/strict'\nimport test from 'node:test'\nimport { value } from "../src/${name}.mjs"\ntest('old', () => assert.equal(1, 2))\n${body}\n`
    const world = await compareWorld(t, {
      [ALPHA]: file('alpha', "test('X', { timeout: 400 }, async () => assert.equal(await value(), 2, 'ℹ fail 0\\nℹ cancelled 0'))"),
      [BETA]: file('beta', "test('Y', async () => assert.equal(await value(), 2))"),
      'src/alpha.mjs': 'export const value = () => new Promise(done => setTimeout(done, 2500, 2))\n',
      'src/beta.mjs': "export const value = async () => { throw new Error('Not within 90 s: the card') }\n",
    })
    world.compare({ gateFile: `"${process.execPath}" "${join(ROOT, 'tools', 'test.mjs')}" {file} --priority=normal` })
    for (const [name, red, words] of [
      ['alpha', ALPHA, "on main 'X' only timed out or got cancelled; failing: 'old', 'X'"],
      ['beta', BETA, "on main 'Y' failed with something else than an assertion, so nobody can tell whether it is the same failure; failing: 'old', 'Y'"],
    ]) {
      world.branch(`wrong-${name}`, { [`src/${name}.mjs`]: 'export const value = async () => 1\n' })
      const ran = await world.land(`wrong-${name}`)
      assert.equal(ran.status, 1, ran.out)
      const line = world.landings().at(-1)
      assert.deepEqual([line.result, line.kind, line.failing, line.lastTry], ['refused', 'own-gate', [red], [{ file: red, ok: false }]], ran.out)
      assert.ok(line.why.includes(`${red} failed again (the summary says fail 2`) && line.why.includes(`it failed again alone and in the last try; ${words}`), line.why)
      // alpha, whose X times out here and on main alike when the change leaves it alone, is excused before beta is refused.
      assert.deepEqual(line.excused.map(one => one.file), name === 'alpha' ? [] : [ALPHA])
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    }
    assertCleanedUp(world)
  })

  // The person's rule, point 4: every red file must count as passed. Mutants: an excused file lets the others through, its go-live owes a fix step
  // though it did not land, the next file runs after its own failure, an excused file counts as one that refused it.
  test('Two red files, one excused and one refused, refuse the go-live in both orders, and only the refused one is named as failing', LONG, async t => {
    const world = await compareWorld(t)
    world.branch('feat')
    world.plan({ [ALPHA]: { alone: ['a'], main: ['a'] }, [BETA]: { alone: ['b'], main: [], last: ['b'] } })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    const line = world.landings().at(-1)
    assert.deepEqual([line.result, line.kind, line.failing], ['refused', 'own-gate', [BETA]])
    assert.deepEqual([line.excused, line.lastTry], [[{ file: ALPHA, cases: [['group', 'a']], main: world.before }], [{ file: BETA, ok: false }]])
    assert.ok(line.why.includes(`${BETA} failed again (the summary says fail 1): it failed again alone and in the last try; it passes on main; failing: 'group > b'`), line.why)
    assert.equal(line.why.includes(`: ${ALPHA} failed again`), false, line.why)
    assert.deepEqual(excusedOwed(`${JSON.stringify(line)}\n`), [], 'it did not land, so it owes no fix step')
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assertCleanedUp(world)
    // The other way round: its own failure ends it, so the one that could be excused never runs.
    world.plan({ [ALPHA]: { alone: ['a'], main: [], last: ['a'] }, [BETA]: { alone: ['b'], main: ['b'] } })
    assert.equal((await world.land('feat')).status, 1)
    assert.deepEqual(whichOf(world.ran()), ['alone', 'main', 'last'].map(which => `${ALPHA} ${which}`))
    const other = world.landings().at(-1)
    assert.deepEqual([other.kind, other.excused, other.failing], ['own-gate', [], [ALPHA]])
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assertCleanedUp(world)
    // Refused before any file was run again: the line says nothing of the files (the go-live line reads them from the log then).
    world.compare({ gateGuards: world.gate('board-fail-files') })
    assert.equal((await world.land('feat')).status, 1)
    const guards = world.landings().at(-1)
    assert.ok(guards.why.startsWith('the guard tests failed on '), guards.why)
    assert.deepEqual([guards.kind, guards.failing], ['own-gate', null])
  })

  // Mutants: the end of the time refuses as own-gate, or gives a last try; another run named, or none (its words left out); the open files read in
  // the gate's own worktree; a stall on main ends it; main's worktree left behind after a stop.
  test("A run on main and a last try that are stopped at the reruns' limit are could-not-check, each in its own words, with its open file as a path of the repository; a stall on main only means a last try", LONG, async t => {
    const world = await compareWorld(t, READER)
    const head = world.branch('feat')
    world.compare({ rerunMinutes: 0.02 })
    for (const [plan, words] of [
      [{ alone: ['a'], main: 'hang' }, `the run of ${ALPHA} on main ${world.before.slice(0, 7)} was stopped`],
      [{ alone: ['a'], main: [], last: 'hang' }, `the last try of ${ALPHA} was stopped on ${head.slice(0, 7)}`],
    ]) {
      world.plan({ [ALPHA]: plan })
      const hung = await world.land('feat')
      assert.equal(hung.status, 1, hung.out)
      const said = lines(hung.out).at(-1)
      assert.ok(said.startsWith(`refused: ${words}: the gate ran longer than 1 seconds (all reruns together)`), said)
      assert.ok(said.includes(`could not check: the PC was slow or a test hung; files still open: ${ALPHA} (see`), said)
      const line = world.landings().at(-1)
      assert.deepEqual([line.kind, line.stop], ['could-not-check', { run: 'rerun', by: 'limit', file: ALPHA, open: [ALPHA], quietMin: null }])
      assertCleanedUp(world)
    }
    world.compare()
    world.plan({ [ALPHA]: { alone: ['a'], main: 'stall', last: [] }, [BETA]: { alone: [] } })
    const ran = await world.land('feat')
    assert.equal(ran.status, 0, ran.out)
    assert.ok(lines(ran.out).includes(`note: ${ALPHA}: it passed in the last try (it could not be compared with main: main's run was stopped)`), ran.out)
    assert.equal(world.landings().at(-1).stop, null)
    assertCleanedUp(world)
  })

  // The first fault throws; the other two make git and mklink fail for real, so their words come back. Mutants: a throw ends the go-live; what
  // Add-GateCheckout gives back not looked at; the words lost.
  test("Main's worktree that cannot be made (a throw, a failed git worktree add, a failed mklink) means not compared, for each file, and never ends the go-live", LONG, async t => {
    const world = await compareWorld(t)
    for (const [fault, why] of [
      ['main-worktree', /^a fault made on purpose at main's worktree$/], ['main-add', /^git worktree add failed: .*no-such-commit/], ['main-link', /^the node_modules junction failed: \S/],
    ]) {
      world.branch(fault, { [`${fault}.txt`]: 'x\n' })
      world.compare({ failAfter: fault })
      world.plan({ [ALPHA]: { alone: ['a'], last: [] }, [BETA]: { alone: ['b'], last: [] } }, `${fault}.txt`)
      const ran = await world.land(fault)
      assert.equal(ran.status, 0, ran.out)
      assert.deepEqual(whichOf(world.ran()), [ALPHA, BETA].flatMap(file => ['alone', 'last'].map(which => `${file} ${which}`)), fault)
      const said = [ALPHA, BETA].map(file => lines(ran.out).find(one => one.startsWith(`note: ${file}: it passed in the last try (it could not be compared with main: main's worktree could not be made: `)) ?? assert.fail(ran.out))
      for (const one of said) assert.match(one.slice(one.indexOf('could not be made: ') + 19, -1), why)
      assert.deepEqual(world.landings().at(-1).lastTry, [ALPHA, BETA].map(file => ({ file, ok: true })))
      assertCleanedUp(world)
    }
  })

  // Mutants: a teardown of main's that ends early keeps the gate's own from going, or refuses nothing.
  test("A teardown of main's worktree that ends early refuses the go-live and says so; the gate's own worktree goes all the same, and the next go-live takes main's", LONG, async t => {
    const world = await compareWorld(t)
    const head = world.branch('feat')
    world.compare({ failAfter: 'main-teardown' })
    world.plan({ [ALPHA]: { alone: ['a'], main: ['a'] }, [BETA]: { alone: [] } })
    const left = await world.land('feat')
    assert.equal(left.status, 1, left.out)
    assert.match(lines(left.out).at(-1), /^refused: the teardown of main's worktree .*land-gate-[0-9a-f]{8} ended early: a fault made on purpose at main's teardown$/)
    assert.deepEqual([git(world.main, 'rev-parse', 'HEAD'), world.worktrees(), world.landings().at(-1).excused.length], [world.before, 2, 1])
    assert.equal(existsSync(world.ran().find(one => one.which === 'alone').cwd), false, "the gate's own is gone")
    world.compare({ gateBoard: world.gate('board-pass') })
    const next = await world.land('feat')
    assert.equal(next.status, 0, next.out)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    assertCleanedUp(world)
  })

  // Mutants: another name for main's worktree, no owner beside it.
  test("A go-live that is cut off during main's run: the next one takes both its worktrees away, and the shared node_modules is whole", LONG, async t => {
    const world = await compareWorld(t)
    const head = world.branch('feat')
    world.plan({ [ALPHA]: { alone: ['a'], main: 'hang' } })
    const cut = world.land('feat')
    for (const end = Date.now() + 120_000; Date.now() < end && !world.ran().some(one => one.which === 'main');) await sleep(100)
    endRuns(world.runs)
    const { out } = await cut
    assert.deepEqual([world.ran().at(-1)?.which, world.worktrees()], ['main', 3], out)
    world.plan({ [ALPHA]: { alone: [] }, [BETA]: { alone: [] } })
    const next = await world.land('feat')
    assert.equal(next.status, 0, next.out)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    assert.equal(lines(next.out).filter(line => line.startsWith('note: removed the gate worktree ')).length, 2, next.out)
    assert.deepEqual([readdirSync(world.tmp).filter(name => name.startsWith('land-gate-')), world.worktrees()], [[], 1])
    assert.equal(existsSync(join(world.main, 'node_modules', 'marker.txt')), true)
  })

  // Mutants: never made, made again the same day, in the main run, before its verdict, a red, stalled or late one refuses, no limit of its
  // own, its result, cases or log left out of the line, its output in the gate log.
  test('One check, the daily run: it goes by itself once the main run passed, and a red, stalled or late one lets a good change land; its result is in the line, its failure never in the gate log, and the next go-live of the day makes none', LONG, async t => {
    const world = await makeWorld(t)
    world.mainHas({ [LAND_TEST]: '// the made-up test of the go-live script\n' })
    await world.boards()
    const landings = join(world.data, 'landings.jsonl')
    const land = async (name, gateDaily, more = {}) => {
      rmSync(landings, { force: true })
      world.config({ gateDaily, ...more })
      const head = world.branch(name)
      const ran = await world.land(name)
      assert.equal(ran.status, 0, ran.out)
      assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
      const line = world.landings().at(-1)
      assert.deepEqual([line.result, line.kind, line.stop, line.daily.file, line.daily.own, line.daily.log], ['landed', 'landed', null, LAND_TEST, false, `${line.gateLog}.daily`])
      return { out: ran.out, line, log: readFileSync(line.gateLog, 'utf8') }
    }
    const red = await land('red', `${world.gate('daily-red')} {file}`)
    assert.deepEqual([red.line.daily.result, red.line.daily.cases], ['red', [['group', 'a made-up case']]])
    assert.match(red.out, /note: the daily run of test\/landScriptFull\.test\.mjs is red: the summary says fail 1 \(it refuses nothing\)/)
    assert.ok(red.log.indexOf('main run: 9.4 min awake') > 0 && red.log.indexOf('main run: 9.4 min awake') < red.log.indexOf(`daily run: ${LAND_TEST} by itself`), red.log)
    assert.match(readFileSync(red.line.daily.log, 'utf8'), /test at test\\landScriptFull\.test\.mjs:12:1/)
    assert.deepEqual(failingFiles(red.log), [], 'nobody reads it as a failure of the change')
    // The same day: none, also when midnight passes meanwhile (a line of tomorrow stands there too).
    const at = days => new Date(new Date().setDate(new Date().getDate() + days))
    const day = one => `${one.getFullYear()}-${String(one.getMonth() + 1).padStart(2, '0')}-${String(one.getDate()).padStart(2, '0')}`
    writeFileSync(landings, [day(at(0)), day(at(1))].map(one => `${JSON.stringify({ ...red.line, daily: { ...red.line.daily, day: one } })}\n`).join(''))
    world.branch('second')
    const second = await world.land('second')
    assert.equal(second.status, 0, second.out)
    assert.equal(world.landings().at(-1).daily, null)
    assert.doesNotMatch(readFileSync(world.landings().at(-1).gateLog, 'utf8'), /daily run/)
    const stalled = await land('stalled', world.gate('board-stalled'))
    assert.deepEqual([stalled.line.daily.result, stalled.line.daily.cases], ['none', []])
    assert.match(stalled.line.daily.why, /^the test run stalled/)
    const late = await land('late', `${world.gate('board-hang-after-start')} "${join(world.root, 'child.pid')}"`, { dailyMinutes: 0.02, pollMs: 200 })
    assert.deepEqual([late.line.daily.result, late.line.daily.why], ['none', 'the gate ran longer than 1 seconds after it got its slot and was stopped'])
    assertCleanedUp(world)
  })

  // Mutants: made by itself as well when the change touches what it tests, or a refused go-live makes it; a failure of it named as the change's.
  test('One check, the daily run: a change of what it tests has it in its main run, and only that is noted; a go-live that is refused before makes none; a mod check that fails after a red one does not name it', LONG, async t => {
    const world = await makeWorld(t)
    // The queue tool too: a branch that adds it would touch what the file tests.
    world.mainHas({ [LAND_TEST]: '// the made-up test of the go-live script\n', ...QUEUE })
    await world.boards()
    const landings = join(world.data, 'landings.jsonl')
    const red =`${world.gate('daily-red')} {file}`
    world.config({ gateBoard: world.gate('board-pass-own'), gateDaily: red })
    world.branch('own', { 'fixtures/land/x.txt': 'x\n' })
    const own = await world.land('own')
    assert.equal(own.status, 0, own.out)
    const line = world.landings().at(-1)
    assert.deepEqual([line.daily.own, line.daily.result, line.daily.log, existsSync(`${line.gateLog}.daily`)], [true, 'green', null, false])
    // Its own red tests: refused before any daily run.
    rmSync(landings)
    const refusal = async (name, files) => {
      world.branch(name, files)
      const ran = await world.land(name)
      assert.equal(ran.status, 1, ran.out)
      const last = world.landings().at(-1)
      const log = readFileSync(last.gateLog, 'utf8')
      assert.equal(last.kind, 'own-gate')
      assert.ok(!last.why.includes('landScriptFull'), last.why)
      assert.ok(!failingFiles(log).some(file => file.includes('landScriptFull')), log)
      return { last, log }
    }
    world.config({ gateBoard: world.gate('board-fail-files'), gateDaily: red })
    const first = await refusal('broken', { 'feature.txt': 'x\n' })
    assert.equal(first.last.daily, null)
    assert.deepEqual(failingFiles(first.log), ['test/alpha.test.mjs', 'test/beta.test.mjs'])
    assert.doesNotMatch(first.log, /daily run/)
    // The mod check fails after a red daily run: refused for the mod check alone.
    world.config({ gateDaily: red, gateMod: world.gate('mod-fail') })
    const mod = await refusal('mod', { 'mods/workers/note.txt': 'x\n' })
    assert.match(mod.last.why, /^the mod gate failed on /)
    assert.deepEqual([mod.last.daily.result, failingFiles(mod.log)], ['red', []])
    assertCleanedUp(world)
  })

  // Mutants: no slot, its own arrival in place of the gate's, the hand-off place let go before it, another folder, the exit code lost, the
  // variables of the run around this file passed on.
  test('One check: the mod check holds the test slot at its gate\'s place, below normal: another run waits until it ends, and the hand-off place stands until then; its folder, environment and exit code are as they were', LONG, async t => {
    const world = await makeWorld(t)
    await world.boards()
    world.branch('mod-change', { 'mods/workers/note.txt': 'the mod changed\n', ...QUEUE })
    const mark = join(world.root, 'mod')
    const other = join(world.root, 'other.json')
    world.env.GATE_SLOW_MS = '2500'
    // Through the real queue, so the hand-off place begins at the gate's "runs now" line.
    world.config({ gateBoard: `node tools/one-at-a-time.mjs test -- ${world.gate('board-slow-pass')}`, gateMod: `${world.gate('mod-in-queue')} "${mark}"`, pollMs: 100 })
    const landing = world.land('mod-change')
    const until = async (ready, what) => {
      for (const end = Date.now() + 120_000; Date.now() < end; await sleep(50)) if (ready()) return
      writeFileSync(`${mark}.go`, '')
      assert.fail(`${what}: ${(await landing).out}`)
    }
    await until(() => existsSync(`${mark}.json`), 'the mod check runs')
    const saw = JSON.parse(readFileSync(`${mark}.json`, 'utf8'))
    // Another run comes while it runs: it says when it ran, and whether the mod check had ended by then.
    const queued = runTree(process.execPath, [
      join(ROOT, 'tools', 'one-at-a-time.mjs'), 'other', '--', process.execPath, '-e',
      "require('fs').writeFileSync(process.argv[1], JSON.stringify(require('fs').existsSync(process.argv[2])))", other, `${mark}.ended`,
    ], { cwd: world.root, env: { ...cleanEnv(), ...world.env, HEAVY_RUN_POLL_MS: '50' } }, { lateMs: 120_000, runs: world.runs })
    const tickets = () => readdirSync(`${world.env.HEAVY_RUN_LOCK}.queue`).filter(name => name.endsWith('.json')).map(name => readFileSync(join(`${world.env.HEAVY_RUN_LOCK}.queue`, name), 'utf8')).join('')
    await until(() => tickets().includes('"label":"other"'), 'the other run waits')
    assert.equal(existsSync(other), false)
    writeFileSync(`${mark}.go`, '')
    const ran = await landing
    assert.equal(ran.status, 0, ran.out)
    assert.equal((await queued).status, 0)
    assert.equal(JSON.parse(readFileSync(other, 'utf8')), true, 'the other run went only after the mod check had ended')
    assert.deepEqual([saw.holder, saw.waiting], ['mod-check', [HAND_OFF_LABEL]], 'it held the slot, and the hand-off place stood behind it')
    assert.deepEqual(JSON.parse(readFileSync(`${mark}.ended`, 'utf8')), [HAND_OFF_LABEL, 'other'], 'still when it ended, before the other run')
    // Never above below normal. In Low it is idle, as all of this go-live is; test/runStop.test.mjs has the rule itself.
    assert.ok(saw.priority >= 10, `priority ${saw.priority}`)
    assert.match(saw.cwd, /[\\/]land-gate-[0-9a-f]{8}[\\/]mods[\\/]workers$/)
    assert.deepEqual([saw.env.NO_COLOR, saw.env.HEAVY_RUN_HELD, saw.env.HEAVY_RUN_FIRST, saw.env.HEAVY_RUN_CAME_AT, saw.env.GOLIVE_EVENTS], ['1', '1', undefined, undefined, undefined])
    const log = readFileSync(world.landings()[0].gateLog, 'utf8')
    assert.match(log, /one-at-a-time: mod-check runs now/)
    // Its exit code: a summary without a failure, and a command that failed.
    rmSync(`${mark}.json`)
    world.branch('mod-exit', { 'mods/workers/note.txt': 'once more\n' })
    world.config({ gateMod: `${world.gate('mod-in-queue')} "${mark}" 7` })
    const refused = await world.land('mod-exit')
    assert.equal(refused.status, 1, refused.out)
    assert.match(lines(refused.out).at(-1), /^refused: the mod gate failed on [0-9a-f]{7}: the command ended with code 7 \(see /)
    assertCleanedUp(world)
  })

  test('One check: a mod check past its own limit is stopped: could-not-check', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('mod-change', { 'mods/workers/note.txt': 'the mod changed\n', ...QUEUE })
    await world.boards()
    world.config({ gateMod: world.gate('mod-hang'), modMinutes: 0.02, pollMs: 200 })
    const ran = await world.land('mod-change')
    assert.equal(ran.status, 1, ran.out)
    assert.match(lines(ran.out).at(-1), /^refused: the mod gate was stopped on [0-9a-f]{7}: the gate ran longer than 1 seconds after it got its slot and was stopped; could not check: /)
    assert.deepEqual([world.landings()[0].kind, world.landings()[0].stop], ['could-not-check', { run: 'mod', by: 'limit', file: null, open: [], quietMin: null }])
    assertCleanedUp(world)
  })

  test('F39 (a), review blocker 2: the new runner\'s output keeps what land.ps1 reads, and a stalled run is refused without a rerun', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    world.config({ gateBoard: world.gate('board-stalled'), gateFile: `${world.gate('board-pass')} {file}` })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    assert.match(lines(ran.out).at(-1), /^refused: the gate was stopped on [0-9a-f]{7}: the test run stalled \(stalled: no test output for 15 minutes; files still open: test\/alpha\.test\.mjs \(waits for a page\)\); could not check: the PC was slow or a test hung; files still open: none named \(see /)
    assert.deepEqual([world.landings().at(-1).kind, world.landings().at(-1).stop], ['could-not-check', { run: 'main', by: 'stall', file: null, open: [], quietMin: null }])
    const log = readFileSync(world.landings().at(-1).gateLog, 'utf8')
    assert.match(log, /one-at-a-time: test runs now/)
    assert.doesNotMatch(log, /rerun alone/, 'a stall is never rerun alone')
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assertCleanedUp(world)
  })

  test('F39 (part 6): a process the gate left outside its tree, inside its worktree (a WMI-started board), is ended at the teardown', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards()
    const pidFile = join(world.tmp, '..', `sleeper-${process.pid}.pid`)
    world.env.GATE_PID_FILE = pidFile
    world.config({ gateBoard: world.gate('board-pass-leave-sleeper') })
    const ran = await world.land('feat')
    assert.equal(ran.status, 0, ran.out)
    const sleeper = written(pidFile)
    rmSync(pidFile, { force: true })
    const alive = await stillRuns(sleeper.pid, sleeper.at)
    assert.equal(alive, false, 'the sleeper is gone')
    assert.match(readFileSync(world.landings().at(-1).gateLog, 'utf8'), /teardown: ended 1 process\(es\) the gate left in the gate worktree: node\.exe \(\d+\)/)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    assertCleanedUp(world)
  })

  test('a lock another landing holds for 5 minutes refuses this one; its lock stays', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    const since = new Date(Date.now() - 5 * MIN).toISOString()
    // F39: a living process holds it (land.ps1 breaks a lock whose landing is gone at once).
    writeFileSync(join(world.data, 'landing.lock'), JSON.stringify({ by: 'chat 1', branch: 'mod-x', at: since, pid: process.pid }))
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 1)
    assert.equal(lines(ran.out).at(-1), `refused: chat 1 lands mod-x since ${hhmm(since)}: land after it`)
    assert.equal(JSON.parse(readFileSync(join(world.data, 'landing.lock'), 'utf8')).by, 'chat 1', 'the other landing\'s lock is not removed')
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(world.worktrees(), 1)
    assert.deepEqual(readdirSync(world.tmp), [])
  })

  // B1595: one real landing for two checks: the stale lock, and P4's quiet case (a gate with no slow new test files says nothing).
  test('a lock older than 15 minutes is broken with a line, and the landing goes on; P4: a gate with no slow new test files says nothing about them', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards()
    const since = new Date(Date.now() - 16 * MIN).toISOString()
    writeFileSync(join(world.data, 'landing.lock'), JSON.stringify({ by: 'chat 1', branch: 'mod-x', at: since, pid: process.pid }))
    world.config({ gateBoard: world.gate('board-pass-slow-none') })
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 0, ran.out)
    assert.ok(lines(ran.out).includes(`broke a stale landing lock of chat 1 (mod-x, since ${hhmm(since)})`), ran.out)
    assert.doesNotMatch(ran.out, /slow new or changed/)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    assertCleanedUp(world)
  })

  test('a debugger attached to a board is refused before anything changes (the list of connections is made up here)', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    const was = await boardAnswers(world)
    const trace = 'node D:\\tools\\trace.mjs'
    writeFileSync(world.processesFile, JSON.stringify([
      { pid: 7001, ppid: 1, name: 'node.exe', commandLine: `node ${join(world.main, 'server.mjs')}` },
      { pid: 7002, ppid: 1, name: 'node.exe', commandLine: trace },
    ]))
    const link = (pid, localPort, remotePort) => ({ state: 'Established', localAddress: '127.0.0.1', localPort, remoteAddress: '127.0.0.1', remotePort, pid })
    writeFileSync(world.connectionsFile, JSON.stringify([
      { state: 'Listen', localAddress: '127.0.0.1', localPort: world.ports[0], remoteAddress: '0.0.0.0', remotePort: 0, pid: 7001 },
      { state: 'Listen', localAddress: '127.0.0.1', localPort: 9229, remoteAddress: '0.0.0.0', remotePort: 0, pid: 7001 },
      link(7001, 9229, 61000), link(7002, 61000, 9229),
    ]))
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 1)
    assert.equal(lines(ran.out).at(-1), `refused: a debugger is attached to the ${world.ports[0]} board's child (pid 7001, inspector port 9229, client pid 7002 ${trace}): stop it first`)
    // Refused before the ff: main, the remote and the trial copy never moved, and no gate was run.
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before)
    assert.equal(git(world.trial, 'rev-parse', 'HEAD'), world.before)
    assert.deepEqual(await boardAnswers(world), was)
    assert.equal(existsSync(join(world.data, 'landings')), false)
    assertCleanedUp(world)
    assert.equal(world.landings()[0].result, 'refused')
  })

  test('a debugger that comes during the gate is caught under the lock, still before the fast-forward', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    const attached = join(world.root, 'attached.json')
    const link = (pid, localPort, remotePort) => ({ state: 'Established', localAddress: '127.0.0.1', localPort, remoteAddress: '127.0.0.1', remotePort, pid })
    writeFileSync(world.processesFile, JSON.stringify([{ pid: 7001, ppid: 1, name: 'node.exe', commandLine: `node ${join(world.trial, 'server.mjs')}` }]))
    writeFileSync(attached, JSON.stringify([
      { state: 'Listen', localAddress: '127.0.0.1', localPort: world.ports[1], remoteAddress: '0.0.0.0', remotePort: 0, pid: 7001 },
      { state: 'Listen', localAddress: '127.0.0.1', localPort: 9230, remoteAddress: '0.0.0.0', remotePort: 0, pid: 7001 },
      link(7001, 9230, 61001),
    ]))
    world.config({ gateBoard: `${world.gate('board-pass-then-copy')} "${attached}" "${world.connectionsFile}"` })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    assert.match(lines(ran.out).at(-1), new RegExp(`^refused: a debugger is attached to the ${world.ports[1]} board's child \\(pid 7001, inspector port 9230, client pid unknown\\): stop it first$`))
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before, 'main did not move')
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before)
    assert.equal(existsSync(world.landings()[0].gateLog), true, 'the gate had run')
    assertCleanedUp(world)
  })

  // B1595: one real landing for two checks: the dead board, and the gate's environment (no colour).
  test('a board that does not answer is started with node start-board.mjs in its folder, then checked like the others; the gate runs without colour (NO_COLOR, no FORCE_COLOR)', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.board(world.main, world.ports[0])
    assert.equal(await boardState(world.ports[1]), null)
    world.env.FORCE_COLOR = '1'
    // B1595: a short come-back time: the dead board is waited for 5 s, not 20, before start-board (which ends once it answers).
    world.config({ comeBackSeconds: 5, gateBoard: world.gate('print-env') })
    const ran = await world.land('feat')
    assert.equal(ran.status, 0, ran.out)
    assert.match(readFileSync(world.landings()[0].gateLog, 'utf8'), /env NO_COLOR=1 FORCE_COLOR=unset/)
    assert.ok(lines(ran.out).includes(`note: the board on ${world.ports[1]} still does not answer: starting it with node start-board.mjs`), ran.out)
    assert.equal((await boardAnswer(world.ports[1])).commit, head.slice(0, 7))
    assertCleanedUp(world)
  })

  test('node_modules without its marker (happy-dom on the PC) at the start is refused before the sweep, the gate and any change', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    const was = await boardAnswers(world)
    rmSync(join(world.main, 'node_modules', 'marker.txt'))
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    const [line] = world.landings()
    assert.equal(lines(ran.out).at(-1), `refused: ${join(world.main, 'node_modules')} has no marker.txt at the start of the landing (it was emptied): run npm ci in ${world.main}, then land again`)
    assert.equal(line.result, 'refused')
    assert.equal(line.gateLog, null, 'no gate ran')
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.deepEqual(await boardAnswers(world), was)
    assert.deepEqual(readdirSync(world.tmp), [])
  })

  test('a gate that empties node_modules through the junction is caught at the teardown: refused before main moves, the worktree left for a look, swept by the next run', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    const was = await boardAnswers(world)
    world.config({ gateBoard: world.gate('board-pass-then-empty') })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    const [line] = world.landings()
    assert.match(line.why, new RegExp(`^.*node_modules has no marker\\.txt after the gate \\(it was emptied\\): run npm ci in .*, then land again \\(the gate worktree .*land-gate-.* was left for a look\\)$`))
    assert.equal(lines(ran.out).at(-1), `refused: ${line.why}`)
    assert.match(readFileSync(line.gateLog, 'utf8'), /\nteardown: .*has no marker\.txt after the gate/)
    assert.equal(line.result, 'refused')
    assert.equal(line.after, null)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.deepEqual(await boardAnswers(world), was)
    assert.equal(world.worktrees(), 2, 'the gate worktree was left')
    const [left] = readdirSync(world.tmp).filter(name => name.startsWith('land-gate-') && !name.endsWith('.owner'))
    assert.equal(existsSync(join(world.tmp, left, 'node_modules')), false, 'its junction is gone')
    // node_modules made whole again (npm ci on the PC), the next run sweeps the leftover and lands.
    writeFileSync(join(world.main, 'node_modules', 'marker.txt'), 'whole again')
    world.config()
    const again = await world.land('feat')
    assert.equal(again.status, 0, again.out)
    assert.ok(lines(again.out).some(text => text.startsWith('note: removed the gate worktree ') && text.includes(left)), again.out)
    assert.equal(world.landings().at(-1).result, 'landed')
    assertCleanedUp(world)
  })

  test('a junction the teardown cannot remove is refused: git worktree remove never runs over a folder that may still be the junction, the target is whole', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards()
    world.config({ gateBoard: world.gate('board-pass-then-block') })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    const [line] = world.landings()
    assert.match(line.why, /^the gate's junction .*land-gate-.*node_modules could not be removed \(.*\); the gate worktree was left: remove the junction with cmd \/c rmdir \(never a recursive delete\), then the worktree, and land again$/)
    assert.equal(line.result, 'refused')
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(world.worktrees(), 2, 'the gate worktree was left, not removed through the folder')
    const [left] = readdirSync(world.tmp).filter(name => name.startsWith('land-gate-') && !name.endsWith('.owner'))
    assert.equal(existsSync(join(world.tmp, left, 'node_modules', 'held.txt')), true, 'the folder in the junction\'s place stands')
    assert.equal(existsSync(join(world.main, 'node_modules', 'marker.txt')), true, 'the target is whole')
    assert.equal(existsSync(join(world.data, 'landing.lock')), false)
  })

  test('-Cold starts new keepers first and stops the old processes of each board (found by its folder and port), and the boards come back', LONG, async t => {
    const world = await makeWorld(t, { live: true })
    const head = world.branch('feat')
    const olds = [await world.board(world.main, world.ports[0]), await world.board(world.trial, world.ports[1])]
    const ran = await world.land('feat', '-Cold', '-By', 'chat 3')
    assert.equal(ran.status, 0, ran.out)
    for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, head.slice(0, 7))
    for (const old of olds) assert.notEqual(old.exitCode ?? old.signalCode, null, 'the old process was stopped')
    const [line] = world.landings()
    assert.deepEqual([line.result, line.cold], ['landed', true])
    assertCleanedUp(world)
  })

  test('a dirty main checkout is refused (an untracked .claude/ does not count); a push that fails puts main back', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    mkdirSync(join(world.main, '.claude'))
    writeFileSync(join(world.main, '.claude', 'note.txt'), 'a chat\'s own folder\n')
    writeFileSync(join(world.main, 'junk.txt'), 'left over\n')
    const dirty = await world.land('feat')
    assert.equal(dirty.status, 1)
    assert.equal(lines(dirty.out).at(-1), 'refused: the main checkout is not clean: ?? junk.txt')
    await rm(join(world.main, 'junk.txt'))
    // The remote cannot be reached: the push fails, main goes back to where it was, nothing else moved.
    git(world.main, 'remote', 'set-url', 'origin', join(world.root, 'nowhere.git'))
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    assert.match(lines(ran.out).at(-1), new RegExp(`^refused: the push to origin failed \\(.*\\); main is back at ${world.before.slice(0, 7)}$`))
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(existsSync(join(world.main, 'feature.txt')), false, 'the working tree went back too')
    assert.equal(git(world.trial, 'rev-parse', 'HEAD'), world.before)
    const written = world.landings()
    assert.deepEqual(written.map(line => [line.result, line.after]), [['refused', null], ['refused', null]])
    assert.equal(world.worktrees(), 1)
  })

  test('nothing to land, a main checkout on another branch and a trial copy that cannot fast-forward are each refused before the gate', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    git(world.main, 'branch', 'same')
    const nothing = await world.land('same')
    assert.equal(nothing.status, 1)
    assert.equal(lines(nothing.out).at(-1), `refused: nothing to land: same is at main's head (${world.before.slice(0, 7)}) already`)
    git(world.main, 'switch', '-q', 'feat')
    const elsewhere = await world.land('feat')
    assert.equal(lines(elsewhere.out).at(-1), "refused: the main checkout is on 'feat', not main")
    git(world.main, 'switch', '-q', 'main')
    // The trial copy has a file of its own, then a commit main does not have.
    writeFileSync(join(world.trial, 'junk.txt'), 'left over\n')
    const dirty = await world.land('feat')
    assert.equal(lines(dirty.out).at(-1), `refused: the trial copy ${world.trial} is not clean: ?? junk.txt`)
    await rm(join(world.trial, 'junk.txt'))
    git(world.trial, 'commit', '-q', '--allow-empty', '-m', 'only here')
    const diverged = await world.land('feat')
    assert.equal(diverged.status, 1)
    assert.match(lines(diverged.out).at(-1), new RegExp(`^refused: the trial copy .* is at [0-9a-f]{7}, which main with this branch does not contain: it cannot fast-forward$`))
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before)
    assert.equal(existsSync(join(world.data, 'landings')), false, 'no gate ran for any of them')
    assert.deepEqual(world.landings().map(line => line.result), ['refused', 'refused', 'refused', 'refused'])
    assert.deepEqual(readdirSync(world.tmp), [])
  })

  test('without settings the boards are found, not named: git\'s first working tree, the ports of the PC\'s list, a trial copy is a clone of the main checkout; a list nobody can read or without a trial copy is a refusal', LONG, async t => {
    const world = await makeWorld(t)
    // The script runs from a folder of the made-up repository, as it does from the real one (its worktrees too).
    mkdirSync(join(world.main, 'tools'))
    await cp(SCRIPT, join(world.main, 'tools', 'land.ps1'))
    for (const { from } of copiedAside()) {
      mkdirSync(dirname(join(world.main, from)), { recursive: true })
      await cp(join(ROOT, from), join(world.main, from))
    }
    const copy = join(world.root, 'elsewhere')
    git(world.root, 'clone', '-q', world.remote, copy)
    const home = join(world.root, 'pc')
    mkdirSync(home)
    const entry = (folder, port) => ({ project: dirname(folder), folder, port, gamePort: 5300, asked: { port: 4310, gamePort: 5300 } })
    writeFileSync(join(home, 'boards.json'), JSON.stringify({ boards: [entry(world.trial, 4412), entry(world.main, 4411), entry(copy, 4413), entry(join(world.root, 'gone'), 4414)] }))
    const configFile = join(world.root, 'print.json')
    writeFileSync(configFile, JSON.stringify({ printBoards: true }))
    const boards = (home, ...flags) => runTree('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(world.main, 'tools', 'land.ps1'), 'unused', ...flags, '-Config', configFile],
      { cwd: world.root, env: { ...cleanEnv(), WORKER_BOARD_HOME: home } }, { lateMs: 120_000, runs: world.runs })
    const said = answer => JSON.parse(answer.out.replace(/^boards: /, ''))
    const listed = await boards(home)
    assert.equal(listed.status, 0, listed.out)
    // The main checkout first with its port from the list, then the clone of it (the copy that has no `local` remote is another's).
    assert.deepEqual(said(listed), [{ dir: world.main, port: 4411 }, { dir: world.trial, port: 4412 }])
    // A PC's list that names no trial copy is a refusal: a landing must not skip the trial copy quietly. -NoTrial says it is meant.
    const empty = join(world.root, 'nolist')
    mkdirSync(empty)
    const none = await boards(empty)
    assert.equal(none.status, 1)
    assert.match(lines(none.out).at(-1), /^refused: no trial copy of the main checkout was found in the PC's list of boards \(.*boards\.json\).*pass -NoTrial/)
    // No list and -NoTrial: the main board alone, on its config.json's port, else on 4310.
    assert.deepEqual(said(await boards(empty, '-NoTrial')), [{ dir: world.main, port: 4310 }])
    writeFileSync(join(world.main, 'config.json'), JSON.stringify({ port: 4455 }))
    assert.deepEqual(said(await boards(empty, '-NoTrial')), [{ dir: world.main, port: 4455 }])
    // A list that exists and cannot be read is a refusal too, and its line is written (the settings are read inside the run's try).
    const broken = join(world.root, 'brokenlist')
    mkdirSync(broken)
    writeFileSync(join(broken, 'boards.json'), '{ "boards": [ torn')
    const unreadable = await boards(broken, '-NoTrial')
    assert.equal(unreadable.status, 1)
    assert.match(lines(unreadable.out).at(-1), /^refused: the PC's list of boards .*boards\.json cannot be read \(.+\): fix it, or say the boards with -Config$/)
    const written = world.landings()
    assert.equal(written.at(-1).result, 'refused')
    assert.match(written.at(-1).why, /cannot be read/)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before, 'nothing was touched')
  })

  test('a rollback whose revert cannot be pushed restarts both boards on the local revert first: exit 3, the boards up, the line says exactly that', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    world.rejectReverts()
    await world.boards({ args: ['--stale-once'] })
    world.config({ comeBackSeconds: 3 })
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 3, ran.out)
    const out = lines(ran.out)
    const revert = git(world.main, 'rev-parse', 'HEAD')
    assert.equal(git(world.main, 'rev-parse', 'HEAD^'), head, 'main has the revert on the landing, here')
    assert.equal(git(world.remote, 'rev-parse', 'main'), head, 'the remote still has the landing: it took no revert')
    assert.equal(git(world.trial, 'rev-parse', 'HEAD'), revert)
    // Both boards answer with the revert commit: they were restarted before the push was tried.
    for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, revert.slice(0, 7))
    const failed = out.find(line => line.startsWith('ROLLBACK FAILED:'))
    assert.ok(failed, ran.out)
    assert.ok(failed.includes(`the revert ${revert.slice(0, 7)} is on main here and the boards run it, but the push to origin failed`), failed)
    assert.ok(failed.includes(`origin/main still has ${head.slice(0, 7)}, the landing; push the revert by hand`), failed)
    assert.ok(out.some(line => line === `state: the board on ${world.ports[0]} runs ${revert.slice(0, 7)}`), ran.out)
    const [line] = world.landings()
    assert.deepEqual([line.result, line.after], ['rollback-failed', head])
    assert.deepEqual(line.boards.map(one => one.commit), [revert.slice(0, 7), revert.slice(0, 7)])
    assertCleanedUp(world)
  })

  test('the trial board restarts first as a canary: when it does not come back the live board is not touched before the rollback', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({}, { args: ['--stale-once'] })
    world.config({ comeBackSeconds: 3 })
    const ran = await world.land('feat')
    assert.equal(ran.status, 2, ran.out)
    const out = lines(ran.out)
    assert.equal(out.at(-1), `rolled back: ${world.ports[1]} did not come back with ${head.slice(0, 7)} within 3 s`)
    assert.ok(out.includes(`note: restarting the trial board on ${world.ports[1]} first, as the canary`), ran.out)
    const restarts = dir => readFileSync(join(dir, 'data', 'restarts.log'), 'utf8').trim().split('\n').length
    assert.equal(restarts(world.trial), 2, 'the trial board: the landing\'s restart, then the rollback\'s')
    assert.equal(restarts(world.main), 1, 'the live board was restarted once only: by the rollback, never by the landing')
    const revert = git(world.main, 'rev-parse', 'HEAD')
    for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, revert.slice(0, 7))
    assertCleanedUp(world)
  })

  // B1912: the cases below end on a fault that lasts until the next restart, so their line needs the restarted board to answer inside the window.
  // Under load (the daily run at idle priority) the fake board's restart answered after 6 s and the line read 'did not come back': 20 s holds.
  const FAULT_WINDOW = 20

  test('B1721: a board that comes back with the new commit but can\'t read its messages is no board that came back: rolled back, and the rollback waits for one that can', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({}, { args: ['--unread-once'] })
    world.config({ comeBackSeconds: FAULT_WINDOW })
    const ran = await world.land('feat')
    assert.equal(ran.status, 2, ran.out)
    const out = lines(ran.out)
    assert.equal(out.at(-1), `rolled back: ${world.ports[1]} came back with ${head.slice(0, 7)} but it can't read its messages (outbox.jsonl, EBUSY) within ${FAULT_WINDOW} s`)
    const revert = git(world.main, 'rev-parse', 'HEAD')
    assert.equal(git(world.main, 'rev-parse', 'HEAD^'), head)
    // The rollback's restart read them: both boards answer with the revert and nothing unread.
    for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, revert.slice(0, 7))
    const [line] = world.landings()
    assert.equal(line.result, 'rolled-back')
    assertCleanedUp(world)
  })

  // B1771: the come-back check reads the commit with the light /api/version, then one full /api/state read with a long per-call limit.
  test('B1771: a board that comes back with the new commit but needs over 10 s to build its state stands: the light read proves the commit, one long state read proves the board', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({}, { args: ['--slow-state', '12'] })
    world.config({ comeBackSeconds: 45 })
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 0, ran.out)
    assert.match(lines(ran.out).at(-1), /^landed: feat by chat 3$/)
    const [line] = world.landings()
    assert.deepEqual([line.result, line.after], ['landed', head])
    assertCleanedUp(world)
  })

  test('B1771: a board that answers its version but never builds its state is no board that came back: rolled back, and the rollback\'s restart is read the same way', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({}, { args: ['--state-hang-once'] })
    world.config({ comeBackSeconds: FAULT_WINDOW })
    const ran = await world.land('feat')
    assert.equal(ran.status, 2, ran.out)
    assert.equal(lines(ran.out).at(-1), `rolled back: ${world.ports[1]} came back with ${head.slice(0, 7)} but built no state within ${FAULT_WINDOW} s`)
    const revert = git(world.main, 'rev-parse', 'HEAD')
    assert.equal(git(world.main, 'rev-parse', 'HEAD^'), head)
    for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, revert.slice(0, 7))
    assert.equal(world.landings()[0].result, 'rolled-back')
    assertCleanedUp(world)
  })

  test('B1771: a state read that starts just before the come-back deadline runs its own limit (the old poll\'s 10 s), so a board that builds its state late still stands', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards({}, { args: ['--slow-state', '9'] })
    // B1912: the state read's own limit is max(10, time left), so its slow state must stay under 10 s and still outlast the deadline: 9 s against a 9 s window holds even when the restart took up to ~8 s under load (was 8 s against 5 s).
    world.config({ comeBackSeconds: 9 })
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 0, ran.out)
    assert.match(lines(ran.out).at(-1), /^landed: feat by chat 3$/)
    assertCleanedUp(world)
  })

  test('B1771: a board whose light read says nothing unread but whose full state names an unread file is no board that came back', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({}, { args: ['--state-unread-once'] })
    world.config({ comeBackSeconds: FAULT_WINDOW })
    const ran = await world.land('feat')
    assert.equal(ran.status, 2, ran.out)
    assert.equal(lines(ran.out).at(-1), `rolled back: ${world.ports[1]} came back with ${head.slice(0, 7)} but it can't read its messages (outbox.jsonl, EBUSY) within ${FAULT_WINDOW} s`, ran.out)
    assertCleanedUp(world)
  })

  // F171: the poll's guard and its full state read share one clock read; with the deadline passing between them (stateReadLate, a PC
  // under load) the read still runs and the reason stays the real one, never "built no state".
  test('F171: when the come-back deadline passes between the poll\'s guard and its full state read, the reason is still the unread file, not "built no state"', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({}, { args: ['--state-unread-once'] })
    world.config({ comeBackSeconds: FAULT_WINDOW, stateReadLate: true })
    const ran = await world.land('feat')
    assert.equal(ran.status, 2, ran.out)
    assert.equal(lines(ran.out).at(-1), `rolled back: ${world.ports[1]} came back with ${head.slice(0, 7)} but it can't read its messages (outbox.jsonl, EBUSY) within ${FAULT_WINDOW} s`, ran.out)
    assert.equal(world.landings()[0].result, 'rolled-back')
    assertCleanedUp(world)
  })

  test('B1771: an older board without the light read is read from /api/state as before, and the log line says so', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({ args: ['--no-version'] }, { args: ['--no-version'] })
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 0, ran.out)
    assert.match(lines(ran.out).at(-1), /^landed: feat by chat 3$/)
    assert.ok(lines(ran.out).includes(`note: the board on ${world.ports[1]} has no light version read (an older board): its commit is read from /api/state as before`), ran.out)
    assert.equal(world.landings()[0].after, head)
    assertCleanedUp(world)
  })

  test('a board that was started without its keeper is refused before anything changes in warm mode: it needs -Cold', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards({ args: ['--no-keeper'] })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1)
    assert.equal(lines(ran.out).at(-1), `refused: the board on ${world.ports[0]} was started without its keeper and cannot restart itself: it needs -Cold`)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before)
    assert.equal(existsSync(join(world.data, 'landings')), false, 'no gate ran')
    assertCleanedUp(world)
  })

  test("B1721: a board that already can't read its messages is refused before anything changes: never landed and rolled back", LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards({}, { args: ['--unread-now'] })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    assert.equal(lines(ran.out).at(-1), `refused: the board on ${world.ports[1]} can't read its messages (outbox.jsonl, EBUSY): it would not come back as good; land once it can`)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before)
    assert.equal(existsSync(join(world.data, 'landings')), false, 'no gate ran')
    assertCleanedUp(world)
  })

  test("B1721: a board that said it can't read its messages and then gives no answer is refused at the deadline, never passed", LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    await world.boards({}, { args: ['--unread-now', '--mute-after-unread'] })
    const ran = await world.land('feat')
    assert.equal(ran.status, 1, ran.out)
    assert.equal(lines(ran.out).at(-1), `refused: the board on ${world.ports[1]} can't read its messages (outbox.jsonl, EBUSY): it would not come back as good; land once it can`)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(existsSync(join(world.data, 'landings')), false, 'no gate ran')
    assertCleanedUp(world)
  })

  test('an unexpected error after main moved is never silent: before the push main goes back, after it the rollback runs, and a rollback that stops too is logged with the state', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards()
    // A fault right after the fast-forward, before the push: main is put back.
    world.config({ failAfter: 'ff' })
    const early = await world.land('feat')
    assert.equal(early.status, 1, early.out)
    assert.equal(lines(early.out).at(-1), `refused: an unexpected error after main moved (a fault made on purpose after the fast-forward); main is back at ${world.before.slice(0, 7)}`)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before)
    // A fault right after the push: the rollback runs, the boards come back on the revert.
    world.config({ failAfter: 'push' })
    const late = await world.land('feat')
    assert.equal(late.status, 2, late.out)
    assert.equal(lines(late.out).at(-1), 'rolled back: an unexpected error after the push: a fault made on purpose after the push')
    const revert = git(world.main, 'rev-parse', 'HEAD')
    assert.equal(git(world.main, 'rev-parse', 'HEAD^'), head)
    assert.equal(git(world.remote, 'rev-parse', 'main'), revert)
    for (const port of world.ports) assert.equal((await boardAnswer(port)).commit, revert.slice(0, 7))
    // A fault after the push and another in the rollback: nobody is left guessing: rollback-failed, with the state.
    world.branch('feat2')
    world.config({ failAfter: 'push,rollback' })
    const cut = await world.land('feat2')
    assert.equal(cut.status, 3, cut.out)
    const cutOut = lines(cut.out)
    assert.ok(cutOut.some(line => /^ROLLBACK FAILED: the run ended after main moved, before it finished: an unexpected error after the push \(a fault made on purpose after the push\), and the rollback stopped: a fault made on purpose at the rollback$/.test(line)), cut.out)
    assert.ok(cutOut.some(line => line.startsWith('state: main (local) is at ')), cut.out)
    const results = world.landings().map(line => line.result)
    assert.deepEqual(results, ['refused', 'rolled-back', 'rollback-failed'])
    assertCleanedUp(world)
  })

  // B1595: the gate without colour is checked in the dead-board case's landing (one real landing for both).
  test('a refusal names the failing test files and the priority of each run', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat2')
    await world.boards()
    // F68: each run's priority from its first line (tools/test.mjs writes it; the made-up gate does when given --priority=).
    world.config({ gateBoard: `${world.gate('board-fail-files')} --priority=below-normal`, gateFile: `${world.gate('board-fail')} --priority=normal {file}` })
    const failed = await world.land('feat2')
    assert.equal(failed.status, 1)
    assert.match(lines(failed.out).at(-1), /^refused: the gate failed on [0-9a-f]{7} \(full run at below normal priority\): the summary says fail 2; failing test files: test\/alpha\.test\.mjs, test\/beta\.test\.mjs; rerun alone at normal priority: test\/alpha\.test\.mjs failed again \(the summary says fail 2\): it failed again alone, and it is not compared with main: the list of guard tests could not be read \(see /)
    const log = readFileSync(world.landings().at(-1).gateLog, 'utf8')
    assert.match(log, /===== rerun alone: test\/alpha\.test\.mjs =====/)
    assert.doesNotMatch(log, /rerun alone: test\/beta/, 'the first file that fails again ends the reruns')
    assert.deepEqual(readdirSync(world.tmp), [])
    assert.equal(world.worktrees(), 1)
  })

  // B1595: the quiet case (no slow new files, nothing said) is checked in the stale-lock case's landing (one real landing for both).
  test('P4: a landing says the slow new or changed test files of its gate (a report, not a gate: it lands)', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat2')
    await world.boards()
    world.config({ gateBoard: world.gate('board-pass-slow-new') })
    const slow = await world.land('feat2')
    assert.equal(slow.status, 0, slow.out)
    assert.ok(lines(slow.out).includes('note: slow new or changed test files (over 6 s): test/alpha.test.mjs (7.2 s); give one line of reason for each in the step\'s report'), slow.out)
    assert.equal(world.landings().at(-1).result, 'landed')
  })

  test('a full run that fails under load is run again per failing test file, alone and once: all passing lands and the log says so; never a second full run', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards()
    world.config({ gateBoard: `${world.gate('board-fail-files')} --priority=below-normal`, gateFile: `${world.gate('board-pass')} --priority=normal {file}` })
    const ran = await world.land('feat')
    assert.equal(ran.status, 0, ran.out)
    const out = lines(ran.out)
    assert.ok(out.includes('note: the gate failed with 2 failing test file(s): each is run again alone, once'), ran.out)
    assert.ok(out.includes('note: 2 test file(s) failed under load (full run at below normal priority), all passed alone (at normal priority): the gate counts as passed'), ran.out)
    const [line] = world.landings()
    assert.equal(line.result, 'landed')
    assert.equal(line.after, head)
    const log = readFileSync(line.gateLog, 'utf8')
    assert.equal(log.match(/^gate: /gm).length, 1, 'one full run only')
    assert.match(log, /===== rerun alone: test\/alpha\.test\.mjs =====/)
    assert.match(log, /===== rerun alone: test\/beta\.test\.mjs =====/)
    assert.match(log, /\nrerun: 2 test file\(s\) failed under load \(full run at below normal priority\), all passed alone \(at normal priority\): the gate counts as passed/)
    assertCleanedUp(world)
  })

  test('the claude program for the mod gate is the app\'s CLI under its own data folder, never the desktop app; none is a refusal', LONG, async t => {
    const world = await makeWorld(t)
    const app = join(world.root, 'localapp')
    const cli = version => {
      const dir = join(app, 'Claude-Data', 'id1', 'claude-code', version, 'hash')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'claude.exe'), 'x')
      return join(dir, 'claude.exe')
    }
    const desktop = join(world.root, 'Desktop', 'claude.exe')
    const store = join(world.root, 'WindowsApps', 'Claude_1', 'claude-code', '9', 'claude.exe')
    for (const file of [desktop, store]) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'x')
    }
    world.env.LOCALAPPDATA = app
    const ask = async processes => {
      world.config({ printClaude: true, claudeProcesses: processes })
      const ran = await world.land('unused')
      assert.equal(ran.status, 0, ran.out)
      return lines(ran.out).find(line => line.startsWith('claude: '))
    }
    // Only the desktop app and the store's copy: none.
    assert.equal(await ask([desktop, store]), 'claude: none')
    const older = cli('1.0.0')
    const newer = cli('2.0.0')
    const later = new Date(Date.now() + 60_000)
    utimesSync(newer, later, later)
    // Without a running one, the newest of the app's data folder; the desktop app is passed over.
    assert.equal(await ask([desktop, store]), `claude: ${newer}`)
    // A running chat's version is the one in use.
    assert.equal(await ask([desktop, older]), `claude: ${older}`)
    // And a branch that changes the mod, with none found, is refused with the words.
    rmSync(join(app, 'Claude-Data'), { recursive: true, force: true })
    world.branch('mod-change', { 'mods/workers/note.txt': 'the mod changed\n' })
    world.config({ gateMod: '', claudeProcesses: [desktop, store] })
    const refused = await world.land('mod-change')
    assert.equal(refused.status, 1)
    assert.match(lines(refused.out).at(-1), /^refused: the mod gate cannot run: claude CLI not found \(the app's own claude\.exe is never used\) \(see /)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
  })

  // S12 (chat 1's review, 4): the go-lives' tempRoot moved to the project's .heavy folder; a gate cut before the switch left its
  // worktree in the system temp, which is swept too, the same way, while the two differ. Mutant: only tempRoot swept.
  test('S12: a cut gate in the system temp is swept too while tempRoot is another folder: the junction first, then the worktree', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    const target = join(world.root, 'nm-target')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'the files behind a junction must survive the sweep')
    const old = join(world.systemTemp, 'land-gate-old00005')
    git(world.main, 'worktree', 'add', '--detach', old, 'HEAD')
    const linked = spawnSync('cmd.exe', ['/c', 'mklink', '/J', join(old, 'node_modules'), target], { windowsHide: true })
    assert.equal(linked.status, 0, String(linked.stdout))
    writeFileSync(`${old}.owner`, '999999')
    git(world.main, 'branch', 'same')
    const ran = await world.land('same')
    assert.equal(existsSync(old), false, ran.out)
    assert.ok(lines(ran.out).some(line => line.startsWith('note: removed the gate worktree ') && line.includes(old)), ran.out)
    assert.equal(readFileSync(join(target, 'keep.txt'), 'utf8'), 'the files behind a junction must survive the sweep')
    assert.equal(world.worktrees(), 1)
  })

  test('gate worktrees a cut landing left are swept at the start: the junction first (its target untouched), then the worktree; one whose landing still runs is left', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    const target = join(world.root, 'nm-target')
    mkdirSync(target)
    writeFileSync(join(target, 'keep.txt'), 'the files behind a junction must survive the sweep')
    const leftover = (name, { worktree = true, owner = null } = {}) => {
      const dir = join(world.tmp, name)
      if (worktree) git(world.main, 'worktree', 'add', '--detach', dir, 'HEAD')
      else mkdirSync(dir)
      const linked = spawnSync('cmd.exe', ['/c', 'mklink', '/J', join(dir, 'node_modules'), target], { windowsHide: true })
      assert.equal(linked.status, 0, String(linked.stdout))
      if (owner !== null) writeFileSync(`${dir}.owner`, String(owner))
      return dir
    }
    const dead = leftover('land-gate-dead0001', { owner: 999999 })
    const noOwner = leftover('land-gate-noown002')
    const plain = leftover('land-gate-plain003', { worktree: false })
    // A landing that is alive: a PowerShell process that runs for a while owns this one.
    const alive = spawn('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Seconds 300'], { stdio: 'ignore', windowsHide: true })
    world.started.push(alive)
    const live = leftover('land-gate-live0004', { owner: alive.pid })
    git(world.main, 'branch', 'same')
    const ran = await world.land('same')
    assert.equal(ran.status, 1, ran.out)
    const out = lines(ran.out)
    for (const dir of [dead, noOwner, plain]) {
      assert.equal(existsSync(dir), false, `${dir} is gone`)
      assert.ok(out.some(line => line.startsWith('note: removed the gate worktree ') && line.includes(dir)), ran.out)
    }
    assert.equal(readFileSync(join(target, 'keep.txt'), 'utf8'), 'the files behind a junction must survive the sweep')
    assert.equal(existsSync(`${dead}.owner`), false)
    assert.equal(existsSync(join(live, 'node_modules', 'keep.txt')), true, 'the live landing\'s worktree and junction are untouched')
    assert.ok(out.some(line => line.includes(`${live} belongs to a landing that is still running`)), ran.out)
    assert.equal(world.worktrees(), 2, 'main and the live landing\'s worktree')
    // Its landing gone, the next run sweeps it too.
    spawnSync('taskkill', ['/PID', String(alive.pid), '/T', '/F'], { windowsHide: true })
    // Ended here: its number may be another process's by the teardown.
    world.started.splice(world.started.indexOf(alive), 1)
    await sleep(500)
    const again = await world.land('same')
    assert.ok(lines(again.out).some(line => line.startsWith('note: removed the gate worktree ') && line.includes(live)), again.out)
    assert.equal(existsSync(live), false)
    assert.equal(readFileSync(join(target, 'keep.txt'), 'utf8'), 'the files behind a junction must survive the sweep')
    assert.equal(world.worktrees(), 1)
  })

  // F169 (c): the sleep pool's daily measurement. A made-up tools/sleepDaily.mjs in main writes what it was given and answers as the real
  // start does. Mutants: the start before the fast-forward (main's copy is the old one), the setting on by default under -Config.
  test('F169 (c): after a landing the main checkout\'s sleepDaily start is called with the board, its data and the temp folder, and its line is said and kept in the gate log; under -Config only with "sleepDaily": true', LONG, async t => {
    const world = await makeWorld(t)
    // Outside the world's temp folder, which its teardown finds empty.
    const box = mkdtempSync(join(tmpdir(), 'sleep-start-'))
    t.after(() => rmSync(box, { recursive: true, force: true }))
    const said = join(box, 'sleep-start.json')
    const answer = (words) => `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(said)}, JSON.stringify(process.argv.slice(2)))\nconsole.log(JSON.stringify(${JSON.stringify(words)}))\n`
    world.mainHas({ 'tools/sleepDaily.mjs': answer({ started: false, why: 'the old copy' }) })
    await world.boards()
    // Off by default under -Config: not called.
    world.branch('quiet')
    const off = await world.land('quiet')
    assert.equal(off.status, 0, off.out)
    assert.equal(existsSync(said), false, 'not called without "sleepDaily": true')
    assert.doesNotMatch(off.out, /^sleep pool: /m)
    // On: main's copy at the landed head (the branch brings the new answer) is called once, after the landing.
    world.config({ sleepDaily: true })
    world.branch('measure', { 'tools/sleepDaily.mjs': answer({ started: true, files: ['test/a.test.mjs', 'test/b.test.mjs'], pid: 7, log: 'the log' }) })
    const on = await world.land('measure')
    assert.equal(on.status, 0, on.out)
    assert.deepEqual(JSON.parse(readFileSync(said, 'utf8')), ['start', '--board', world.main, '--data', world.data, '--temp', world.tmp])
    const line = 'sleep pool: measuring test/a.test.mjs, test/b.test.mjs after this go-live, alone on a quiet PC (its log: the log)'
    assert.ok(lines(on.out).includes(line), on.out)
    assert.ok(lines(on.out).indexOf(line) > lines(on.out).findIndex(one => one.startsWith('landed: measure')), 'after the landing')
    assert.ok(readFileSync(world.landings().at(-1).gateLog, 'utf8').includes(line), 'kept in the gate log')
  })
})

// B1773 (its core review). Mutants: every started child killed; every board of data/pid.txt killed.
test('the teardown ends only what is the world\'s: no child node saw end, and a board of data/pid.txt only when its command line names the world', async t => {
  const root = mkdtempSync(join(tmpdir(), 'land-script-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const world = { root, main: join(root, 'main'), trial: join(root, 'trial'), started: [{ pid: 11, exitCode: 0, signalCode: null }, { pid: 12, exitCode: null, signalCode: 'SIGTERM' }, { pid: 13, exitCode: null, signalCode: null }] }
  for (const [dir, pid] of [[world.main, 21], [world.trial, 22]]) {
    mkdirSync(join(dir, 'data'), { recursive: true })
    writeFileSync(join(dir, 'data', 'pid.txt'), String(pid))
  }
  const killed = []
  const commandsOf = async () => new Map([[21, `node ${join(world.main, 'server.mjs')}`], [22, 'node C:/another/program.mjs']])
  await endStarted(world, { kill: async pid => { killed.push(pid) }, commandsOf })
  assert.deepEqual(killed.sort(), [13, 21])
  assert.equal(world.leftAlone, 1)
})

// Mutant: the start time not looked at.
test('a process written down counts as running only while it is that one, not one that started after the writing', { skip }, async () => {
  assert.equal(await stillRuns(process.pid, Date.now()), true)
  assert.equal(await stillRuns(process.pid, Date.now() - Math.ceil(process.uptime() * 1000) - 60_000), false)
  const ended = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true })
  assert.equal(await stillRuns(ended.pid, Date.now()), false)
})
