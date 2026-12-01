// The go-live script, tools/land.ps1, run for real in Windows PowerShell against made-up things only (the world: test/landWorld.mjs).
// B1595 (2026-11-28): this file runs in every go-live, so it holds only the core: the happy landing (main, the remote and the trial
// copy fast-forward, both boards come back on it), one refusal before anything changes, the rollback with ONE revert commit, and the
// checks of the script's own text. Every other real run is in test/landScriptFull.test.mjs, which runs in
// a go-live that changes the go-live code, and once a day (src/goliveFiles.mjs).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test, { describe } from 'node:test'

import { assertCleanedUp, boardState, git, lines, LONG, makeWorld, SCRIPT, skip } from './landWorld.mjs'

// B1595: the three real runs go at once (each in its own world: its folders, ports and heavy-run lock), so the file takes about
// the longest of them, not their sum.
describe('the real runs, at once', { concurrency: true }, () => {
  test('a landing: main moves to the gated head, the remote and the trial copy follow, both boards come back on it, one line says so', LONG, async t => {
    const world = await makeWorld(t, { live: true })
    const head = world.branch('feat')
    await world.boards()
    const was = await Promise.all(world.ports.map(boardState))
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 0, ran.out)
    const out = lines(ran.out)
    assert.match(out.at(-1), /^landed: feat by chat 3$/)
    assert.ok(out.includes(`boards: the main board on ${world.ports[0]} (${world.main}), the trial board on ${world.ports[1]} (${world.trial})`), 'the boards chosen are said on every run')
    assert.ok(out.some(line => line === `before ${world.before.slice(0, 7)} -> after ${head.slice(0, 7)} (trial ${head.slice(0, 7)})`), ran.out)
    // Main, the remote and the trial copy are on the gated head, as a fast-forward.
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), head)
    assert.equal(git(world.remote, 'rev-parse', 'main'), head)
    assert.equal(git(world.trial, 'rev-parse', 'HEAD'), head)
    assert.equal(git(world.main, 'rev-parse', 'main^'), world.before)
    // Both boards restarted and run the new commit.
    const now = await Promise.all(world.ports.map(boardState))
    now.forEach((state, at) => {
      assert.equal(state.commit, head.slice(0, 7))
      assert.ok(state.since > was[at].since, 'restarted')
    })
    for (const port of world.ports) assert.ok(out.some(line => new RegExp(`^${port}: commit ${head.slice(0, 7)} since \\d\\d:\\d\\d:\\d\\d$`).test(line)), ran.out)
    // The gate ran on the exact head in a worktree with the junction, and left no trace.
    const log = readFileSync(world.landings()[0].gateLog, 'utf8')
    assert.match(log, /node_modules marker: present/)
    assert.match(log, /\u2139 fail 0/)
    assert.ok(!log.includes('mod gate'), 'the branch does not touch mods/workers: no mod gate')
    assertCleanedUp(world)
    // One landings line, with every field.
    const written = world.landings()
    assert.equal(written.length, 1)
    const [line] = written
    // P3: `kind` (src/landing.mjs landingKind) stands after result: landed here.
    assert.deepEqual(Object.keys(line), ['at', 'by', 'branch', 'head', 'before', 'after', 'trial', 'result', 'kind', 'why', 'boards', 'cold', 'gateLog', 'branches', 'check', 'stop', 'daily', 'excused', 'lastTry', 'failing'])
    assert.deepEqual(line.check, { starts: { of: 12, failed: 1, medianMs: 22, highestMs: 274 }, level: 'full', mainMin: 9.4, slow: true }, 'how fast the PC was (One check)')
    assert.match(ran.out, /note: the PC was slow: the main run took 9\.4 min awake/, 'a warning, never a refusal')
    assert.deepEqual([line.by, line.branch, line.head, line.before, line.after, line.trial, line.result, line.kind, line.why, line.cold], ['chat 3', 'feat', head, world.before, head, head, 'landed', 'landed', null, false])
    assert.deepEqual(line.boards.map(one => [one.port, one.commit]), world.ports.map(port => [port, head.slice(0, 7)]))
    assert.ok(line.boards.every(one => Number.isFinite(one.since)))
    assert.match(line.gateLog, /landings[\\/]\d{8}-\d{6}-feat\.log$/)
    // 2026-11-09: the landed branch is cleaned up: the local one is gone (it was never on the remote); the line and a say line hold it.
    assert.equal(git(world.main, 'branch', '--list', 'feat'), '', 'the local branch is removed')
    assert.deepEqual(line.branches, { swept: [], kept: [], landed: { remote: 'kept: not on the remote', local: 'removed' } })
    assert.ok(out.includes('branch feat: kept on origin: not on the remote; removed locally'), ran.out)
  })

  test('-Head (part B): the given commit lands, not the local branch\'s head; a local commit made meanwhile stays off main and keeps the branch', LONG, async t => {
    const world = await makeWorld(t, { live: true })
    const approved = world.branch('feat')
    // The builder's folder moved the local branch past the approved head (an unpushed commit): the line lands the approved head alone.
    git(world.main, 'switch', '-q', 'feat')
    writeFileSync(join(world.main, 'later.txt'), 'a commit after the go\n')
    git(world.main, 'add', '-A')
    git(world.main, 'commit', '-q', '-m', 'a commit after the go')
    const later = git(world.main, 'rev-parse', 'HEAD')
    git(world.main, 'switch', '-q', 'main')
    await world.boards()
    const ran = await world.land('feat', '-By', 'go-live line - B1 - w', '-Head', approved.toUpperCase())
    assert.equal(ran.status, 0, ran.out)
    const out = lines(ran.out)
    assert.match(out.at(-1), /^landed: feat by go-live line - B1 - w$/)
    assert.ok(out.some(line => line === `before ${world.before.slice(0, 7)} -> after ${approved.slice(0, 7)} (trial ${approved.slice(0, 7)})`), ran.out)
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), approved, 'main is at the approved head, not the local branch\'s')
    assert.equal(git(world.remote, 'rev-parse', 'main'), approved)
    assert.equal(git(world.trial, 'rev-parse', 'HEAD'), approved)
    assert.equal(git(world.main, 'rev-parse', 'refs/heads/feat'), later, 'the local branch is untouched')
    const [line] = world.landings()
    assert.deepEqual([line.head, line.after, line.result], [approved, approved, 'landed'])
    // The clean-up keeps the local branch: its later commit is not on main.
    assert.deepEqual(line.branches.landed, { remote: 'kept: not on the remote', local: 'kept: not fully merged into main' })
    assertCleanedUp(world)
    const log = readFileSync(line.gateLog, 'utf8')
    assert.match(log, new RegExp(`landing of feat \\(${approved}\\)`), 'the gate ran on the approved head')
  })

  test('-Head (part B): a short hash, a commit the main checkout does not have, an empty and a blank value are refused before anything changes', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    // A later local commit on the branch: an empty -Head must never land it (chat 1's read of -Head: an empty value from a fault in the runner).
    git(world.main, 'switch', '-q', 'feat')
    writeFileSync(join(world.main, 'later.txt'), 'a commit after the go\n')
    git(world.main, 'add', '-A')
    git(world.main, 'commit', '-q', '-m', 'a commit after the go')
    const later = git(world.main, 'rev-parse', 'HEAD')
    git(world.main, 'switch', '-q', 'main')
    await world.boards()
    const was = await Promise.all(world.ports.map(boardState))
    const short = await world.land('feat', '-Head', head.slice(0, 7))
    assert.equal(short.status, 1)
    assert.equal(lines(short.out).at(-1), `refused: -Head must be the full commit hash (40 hex characters) of a commit in the main checkout: got '${head.slice(0, 7)}'`)
    const unknown = await world.land('feat', '-Head', 'f'.repeat(40))
    assert.equal(unknown.status, 1)
    assert.equal(lines(unknown.out).at(-1), 'refused: -Head fffffff is not a commit in the main checkout: fetch feat first')
    const empty = await world.land('feat', '-Head', '')
    assert.equal(empty.status, 1, empty.out)
    assert.equal(lines(empty.out).at(-1), "refused: -Head must be the full commit hash (40 hex characters) of a commit in the main checkout: got ''")
    const blank = await world.land('feat', '-Head', '   ')
    assert.equal(blank.status, 1, blank.out)
    assert.equal(lines(blank.out).at(-1), "refused: -Head must be the full commit hash (40 hex characters) of a commit in the main checkout: got '   '")
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), world.before)
    assert.equal(git(world.remote, 'rev-parse', 'main'), world.before)
    assert.equal(git(world.main, 'rev-parse', 'refs/heads/feat'), later, 'the local branch is untouched')
    assert.deepEqual(await Promise.all(world.ports.map(boardState)), was, 'nothing restarted')
    assert.equal(existsSync(join(world.data, 'landings')), false, 'no gate ran')
    assertCleanedUp(world)
    assert.deepEqual(world.landings().map(one => [one.result, one.kind, one.head]), Array(4).fill(['refused', 'pc-fault', null]))
  })

  test('a branch that does not contain main is refused before anything changes: main, the remote and the boards stay as they were', LONG, async t => {
    const world = await makeWorld(t)
    world.branch('feat')
    const moved = world.mainMoves()
    await world.boards()
    const was = await Promise.all(world.ports.map(boardState))
    const ran = await world.land('feat')
    assert.equal(ran.status, 1)
    assert.equal(lines(ran.out).at(-1), 'refused: merge main into feat first')
    assert.equal(git(world.main, 'rev-parse', 'HEAD'), moved)
    assert.equal(git(world.remote, 'rev-parse', 'main'), moved)
    assert.deepEqual(await Promise.all(world.ports.map(boardState)), was, 'nothing restarted')
    assert.equal(existsSync(join(world.data, 'landings')), false, 'no gate ran')
    assertCleanedUp(world)
    const [line] = world.landings()
    assert.deepEqual([line.result, line.after, line.why, line.by, line.branch, line.gateLog], ['refused', null, 'merge main into feat first', 'unknown', 'feat', null])
  })

  test('a board that comes back with the OLD commit is rolled back with ONE revert commit: no reset, no force, the remote keeps its history', LONG, async t => {
    const world = await makeWorld(t)
    const head = world.branch('feat')
    await world.boards({ args: ['--stale-once'] })
    world.config({ comeBackSeconds: 3 })
    const ran = await world.land('feat', '-By', 'chat 3')
    assert.equal(ran.status, 2, ran.out)
    const out = lines(ran.out)
    assert.equal(out.at(-1), `rolled back: ${world.ports[0]} did not come back with ${head.slice(0, 7)} within 3 s`)
    // Main has the revert on top of the landing, its tree is the old head's, and the remote has both (a push, never a force).
    const revert = git(world.main, 'rev-parse', 'HEAD')
    assert.notEqual(revert, head)
    assert.notEqual(revert, world.before, 'main was not reset')
    assert.equal(git(world.main, 'rev-parse', 'HEAD^'), head)
    assert.equal(git(world.main, 'rev-parse', 'HEAD^{tree}'), git(world.main, 'rev-parse', `${world.before}^{tree}`))
    assert.equal(git(world.main, 'log', '-1', '--format=%s'), `Revert the landing of feat (${world.before.slice(0, 7)}..${head.slice(0, 7)}): ${world.ports[0]} did not come back with ${head.slice(0, 7)} within 3 s`)
    assert.equal(git(world.remote, 'rev-parse', 'main'), revert)
    git(world.remote, 'merge-base', '--is-ancestor', head, 'main')
    assert.equal(existsSync(join(world.main, 'feature.txt')), false, 'the working tree is the old tree again')
    assert.equal(git(world.trial, 'rev-parse', 'HEAD'), revert)
    // Both boards were restarted on the revert and answer with it.
    for (const port of world.ports) assert.equal((await boardState(port)).commit, revert.slice(0, 7))
    const [line] = world.landings()
    assert.deepEqual([line.result, line.head, line.before, line.after, line.cold], ['rolled-back', head, world.before, head, false])
    assert.match(line.why, new RegExp(`^${world.ports[0]} did not come back with ${head.slice(0, 7)} within 3 s$`))
    assert.deepEqual(line.boards.map(one => one.commit), [revert.slice(0, 7), revert.slice(0, 7)])
    assertCleanedUp(world)
  })
})

// The script's own text.

const text = () => readFileSync(SCRIPT, 'utf8')

/** The lines of the script that push; the git calls are arrays like @('push', $remote, 'main'). */
const pushLines = source => source.split('\n').filter(line => /'push'/.test(line))
const forcesAPush = source => pushLines(source).some(line => /--force|--mirror|'-f'|\+main|:main/.test(line))
/** 2026-11-09: the one push that deletes is the branch clean-up's, of a name that is checked (never main, fully merged) first. */
const DELETE_PUSH = "@('push', $remote, '--delete', $Name)"

test('no push in the script is forced, and no command in it takes work back by force; the one delete is of a checked branch name, never main', () => {
  const source = text()
  assert.ok(pushLines(source).length >= 2, 'the landing\'s push and the revert\'s push are both there')
  assert.equal(forcesAPush(source), false)
  const deletes = pushLines(source).filter(line => /--delete/.test(line))
  assert.equal(deletes.length, 1, 'one push deletes: the branch clean-up')
  assert.ok(deletes[0].includes(DELETE_PUSH), deletes[0])
  const removeRemote = source.slice(source.indexOf('function Remove-RemoteBranch'), source.indexOf(DELETE_PUSH))
  assert.ok(removeRemote.includes("if ($Name -eq 'main') { return 'main is never removed' }"), 'main is refused before the delete')
  assert.ok(removeRemote.includes('Get-NotOnMainWhy $Heads[$Name] $Heads[\'main\']'), 'the merge check comes before the delete')
  assert.ok(/if \(\$null -ne \$why\) \{ return \$why \}/.test(removeRemote), 'an unmerged branch returns before the delete')
  assert.ok(!/--force/.test(source), 'no --force anywhere (a git worktree remove without it)')
  assert.ok(!/\s-f(\s|$)/.test(source), 'no -f anywhere')
  for (const forbidden of ['reset --hard', 'checkout --', "'checkout'", "'restore'", "'stash'", "'clean'"]) assert.ok(!source.includes(forbidden), forbidden)
  // The check catches the mutant: a push with --force, or with a plus in front of the branch.
  assert.equal(forcesAPush(source.replace("@('push', $remote, 'main')", "@('push', '--force', $remote, 'main')")), true)
  assert.equal(forcesAPush(source.replace("@('push', $remote, 'main')", "@('push', $remote, '+main')")), true)
  assert.equal(forcesAPush(source.replace("@('push', $remote, 'main')", "@('push', '-f', $remote, 'main')")), true)
})

test('the debugger check comes before the fast-forward in the order of the run, the lock before the gate (F39)', () => {
  const run = text().slice(text().indexOf('function Invoke-Run'))
  const at = word => run.indexOf(word)
  assert.ok(at('Test-Ready $false') < at('Test-Debugger') && at('Test-Debugger') < at("'lock-take'"), 'the early checks, then the lock')
  assert.ok(at("'lock-take'") < at('\n  Invoke-Gate'), 'F39: the lock is taken before the gate')
  assert.ok(at('\n  Invoke-Gate') < at('Test-Ready $true'), 'the second look is under the lock, after the gate')
  assert.ok(run.lastIndexOf('Test-Debugger') < at("'merge', '--ff-only', $script:headFull"), 'the second debugger check is before the fast-forward')
  assert.ok(at("'merge', '--ff-only', $script:headFull") < at('Publish-Main'), 'main moves, then it is pushed')
})

test('the lock is refreshed at each phase, the settings are read inside the try, and a process is stopped only through Stop-Tree', () => {
  const source = text()
  const run = source.slice(source.indexOf('function Invoke-Run'), source.indexOf('\ntry {\n  Invoke-Run'))
  // The heartbeat: after the lock is taken and checked, after the fast-forward, after the push, after the trial copy; and per board.
  assert.ok((run.match(/Update-LockBeat/g) ?? []).length >= 4)
  assert.ok(run.indexOf("'lock-take'") < run.indexOf('Update-LockBeat $true'), 'the first beat is under the lock and must hold')
  assert.ok(run.indexOf('Update-LockBeat $true') < run.indexOf("'merge', '--ff-only', $script:headFull"), 'a lock that is not ours is a refusal before main moves')
  assert.match(source, /function Restart-AllBoards[\s\S]*Update-LockBeat[\s\S]*function Read-Boards/)
  assert.match(source, /function Invoke-Rollback[\s\S]*Update-LockBeat/)
  // The settings: read by a function the run calls inside its try, never at the top of the script.
  assert.ok(run.startsWith('function Invoke-Run {\n  Initialize-Settings\n'))
  assert.ok(!/^\$cfg = .*ConvertFrom-Json/m.test(source), 'the settings file is not read outside the try')
  // taskkill, under an error preference of Stop, only where a complaint is caught.
  const kills = source.split('\n').filter(line => /taskkill/.test(line) && !/^\s*#/.test(line))
  assert.equal(kills.length, 1)
  assert.match(source, /function Stop-Tree\(\[int\]\$ProcId\) \{\n  try \{ & taskkill [^\n]*\} catch \{ \$null = \$_ \}/)
  assert.ok(!/Stop-Process[^\n]*\$process/.test(source.replace(/function Stop-Tree[\s\S]*?\n\}/, '')), 'a process the script started is stopped through Stop-Tree')
})

test('the script is plain ASCII and has no syntax error in Windows PowerShell', { skip }, () => {
  assert.ok(/^[\x09\x0a\x0d\x20-\x7e]*$/.test(text()), 'a character above ASCII')
  const ran = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$errors = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:LAND_SCRIPT, [ref]$null, [ref]$errors); $errors.Count'],
  { encoding: 'utf8', env: { ...process.env, LAND_SCRIPT: SCRIPT }, windowsHide: true })
  assert.equal(ran.stdout.trim(), '0', ran.stdout + ran.stderr)
})

test('F39, the re-check: a failed beat during the gate is tried once more before it ends the gate', () => {
  const source = readFileSync(SCRIPT, 'utf8').replace(/\r\n/g, '\n')
  const loop = source.slice(source.indexOf('function Invoke-GateCommand'), source.indexOf('function Add-FileBytes'))
  assert.match(loop, /try \{ Update-LockBeat \$true \} catch \{\n\s+\$script:refused = \$false\n\s+\$script:why = \$null\n\s+\$script:stage = \$null\n\s+Start-Sleep -Milliseconds 1000\n\s+try \{ Update-LockBeat \$true \} catch \{ Stop-GateTree \$process; throw \}/)
})