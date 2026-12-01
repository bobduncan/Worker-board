// The go-live's check of the repository's shared git config (chat 1, 2026-12-01: that day tests had written core.bare = true and an
// author of theirs into it; on 2026-11-21 a review helper had set one). First the rule (src/landing.mjs repoFaults), then land.ps1
// itself on made-up repositories (test/landWorld.mjs): it stops before anything changes, with the line's own kind.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { PC_KEYS } from '../src/config.mjs'
import { KINDS, gitSettings, landingKind, originKey, repoFaults } from '../src/landing.mjs'
import { RETURNS, landingResult } from '../src/work/goliveLine.mjs'
import { git, makeWorld } from './landWorld.mjs'

const ORIGIN = 'https://github.com/someone/Some-board.git'
const AGREED = { origin: ORIGIN, author: 'Ann Gardener <ann@example.invalid>' }
const GOOD = { 'core.bare': 'false', 'remote.origin.url': ORIGIN, 'user.name': 'Ann Gardener', 'user.email': 'ann@example.invalid' }
/** The faults of `GOOD` with `changes` (a list is more than one value, null is none), against `agreed`: also undefined, when it is given. */
const faults = (changes = {}, ...given) => repoFaults({
  settings: new Map(Object.entries({ ...GOOD, ...changes }).filter(([, value]) => value !== null).map(([key, value]) => [key, [value].flat()])),
  agreed: given.length === 0 ? AGREED : given[0],
})

test('a config as agreed has no faults, also without core.bare', () => {
  assert.deepEqual(faults(), [])
  assert.deepEqual(faults({ 'core.bare': null }), [])
  for (const no of ['no', 'off', '0', 'FALSE', '']) assert.deepEqual(faults({ 'core.bare': no }), [], no)
})

test('core.bare that is not false, and any core.worktree, are faults with their right value, whatever is agreed', () => {
  for (const yes of ['true', 'yes', 'on', '1', 'TRUE', 'what']) assert.deepEqual(faults({ 'core.bare': yes }), [`core.bare is ${yes}: it must be false`])
  assert.deepEqual(faults({ 'core.bare': ['false', 'true'] }), ['core.bare is true: it must be false'], 'the last one counts, as for git')
  assert.deepEqual(faults({ 'core.worktree': 'C:/elsewhere' }), ['core.worktree is C:/elsewhere: it must not be there'])
  assert.deepEqual(faults({ 'core.worktree': '' }).length, 1)
  assert.ok(faults({ 'core.bare': 'true', 'core.worktree': 'x' }, undefined).some(one => one.startsWith('core.bare')))
})

test('the origin: one url, the agreed one; a different push url is a fault; no password is ever said', () => {
  assert.deepEqual(faults({ 'remote.origin.url': null }), [`origin is not set: it must be ${ORIGIN}`])
  assert.deepEqual(faults({ 'remote.origin.url': 'C:/made-up/remote.git' }), [`origin is C:/made-up/remote.git: it must be ${ORIGIN}`])
  assert.equal(faults({ 'remote.origin.url': [ORIGIN, 'https://elsewhere.invalid/x'] }).length, 1, 'a push would go to both')
  assert.deepEqual(faults({ 'remote.origin.pushurl': ORIGIN.slice(0, -4) }), [])
  assert.deepEqual(faults({ 'remote.origin.pushurl': [ORIGIN, 'https://elsewhere.invalid/x'] }), [`origin pushes to https://elsewhere.invalid/x: it must push to ${ORIGIN}`])
  const [said] = faults({ 'remote.origin.url': 'https://ann:secret@github.com/else/where' })
  assert.match(said, /^origin is https:\/\/\.\.\.@github\.com\/else\/where/)
  assert.doesNotMatch(said, /secret/)
})

test('origins are the same with or without ".git" or "/" at the end and in any case of the host; a path\'s case and another host count', () => {
  const same = [ORIGIN, ORIGIN.slice(0, -4), `${ORIGIN}/`, `${ORIGIN.slice(0, -4)}//`, ORIGIN.replace('github.com', 'GitHub.COM'), ORIGIN.replace('https', 'HTTPS'), ` ${ORIGIN} `]
  assert.deepEqual(same.map(originKey).filter(key => key !== originKey(ORIGIN)), [])
  for (const other of [ORIGIN.replace('Some', 'some'), ORIGIN.replace('github', 'gitlab'), ORIGIN.replace('https', 'http'), `${ORIGIN}.git`, ORIGIN.replace('//', '//ann@')]) assert.notEqual(originKey(other), originKey(ORIGIN), other)
  assert.equal(originKey('git@GitHub.com:Someone/board.git'), originKey('git@github.com:Someone/board'))
  assert.notEqual(originKey('git@github.com:Someone/board'), originKey('git@github.com:someone/board'))
  assert.equal(originKey('D:\\made-up\\remote.git'), originKey('D:/made-up/remote'))
  assert.notEqual(originKey('D:/made-up/remote'), originKey('d:/made-up/remote'), 'a drive is no host')
})

test('the author: both parts as agreed; "none" means neither is set', () => {
  assert.deepEqual(faults({ 'user.name': 'Land Test', 'user.email': 'land@test.invalid' }), ['the author is Land Test <land@test.invalid>: it must be Ann Gardener <ann@example.invalid>'])
  assert.equal(faults({ 'user.email': 'p@x' }).length, 1)
  assert.equal(faults({ 'user.name': 'ann gardener' }).length, 1, 'its letter case counts')
  assert.deepEqual(faults({ 'user.name': null, 'user.email': null }), ['the author is not set: it must be Ann Gardener <ann@example.invalid>'])
  const none = { ...AGREED, author: 'none' }
  assert.deepEqual(faults({ 'user.name': null, 'user.email': null }, none), [])
  assert.deepEqual(faults({ 'user.name': null }, none), ['the author is (no name) <ann@example.invalid>: it must be not set (no user.name and no user.email)'])
  assert.equal(faults({ 'user.email': null }, none).length, 1)
  assert.deepEqual(faults({ 'user.name': ['p', 'Ann Gardener'] }), [], 'the last one counts, as for git')
})

test('a missing or wrong agreed value is a fault: there is no default', () => {
  for (const agreed of [undefined, null, [], 'x', {}]) {
    assert.deepEqual(faults({}, agreed), ["config.json has no gitCheck.origin: the url of the board's own repository must be there", 'config.json has no gitCheck.author: it must be "name <email>" or "none"'], JSON.stringify(agreed))
  }
  assert.equal(faults({}, { ...AGREED, origin: ' ' }).length, 1)
  assert.equal(faults({}, { ...AGREED, author: 7 }).length, 1)
  for (const author of ['Ann', '<ann@example.invalid>', 'Ann <>', 'None', 'Ann <a b>']) assert.deepEqual(faults({}, { ...AGREED, author }), [`gitCheck.author in config.json is "${author}": it must be "name <email>" or "none"`])
})

test('gitSettings reads what git itself prints: a key with no value, more than one value, and a value over two lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'repo-config-'))
  try {
    const file = join(dir, 'config')
    writeFileSync(file, '[core]\n\tbare\n\tWorkTree = C:/else\n[user]\n\tname = "two\\nlines"\n\temail = a=b@x\n[remote "origin"]\n\turl = one\n\turl = two\n')
    const read = gitSettings(execFileSync('git', ['config', '--file', file, '--list', '--null'], { encoding: 'utf8', windowsHide: true }))
    assert.deepEqual(Object.fromEntries(read), { 'core.bare': ['true'], 'core.worktree': ['C:/else'], 'user.name': ['two\nlines'], 'user.email': ['a=b@x'], 'remote.origin.url': ['one', 'two'] })
    assert.equal(gitSettings('').size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("the line's own kind is never the change's: the go-live line takes it as a fault; the agreed values stay on their PC", () => {
  assert.ok(KINDS.includes('repo-fault'))
  assert.equal(landingKind({ result: 'refused', stage: 'repo-fault' }), 'repo-fault')
  assert.equal(landingKind({ result: 'landed', stage: 'repo-fault' }), 'landed')
  assert.ok(PC_KEYS.includes('gitCheck'), 'the carry tool leaves it here, and a board with a data home does not call it ignored')
  assert.ok(!RETURNS.includes('repo-fault'))
  const item = { state: 'landing', branch: 'feat', head: 'a'.repeat(40), startedAt: 1 }
  const result = landingResult(item, [{ at: 2, branch: 'feat', head: item.head, result: 'refused', kind: 'repo-fault', why: 'the config', gateLog: null }], { now: 3 })
  assert.deepEqual([result.kind, result.why], ['fault', 'refused: the config'])
})

test('land.ps1 looks before anything else that uses the repository', () => {
  const land = readFileSync(new URL('../tools/land.ps1', import.meta.url), 'utf8').replaceAll('\r\n', '\n')
  const run = land.slice(land.indexOf('\nfunction Invoke-Run {'))
  const at = name => run.indexOf('\n  ' + name)
  assert.ok(at('Test-RepoConfig') > 0)
  for (const later of ['$missing = Get-NodeModulesWhy', 'Remove-LeftoverGates', 'try { Invoke-BranchSweep }', 'Test-Ready', '$took = Invoke-Landing', 'Invoke-Gate']) assert.ok(at(later) > at('Test-RepoConfig'), later)
})

// Two runs of about 10 s each: every fault of the config together, and no config.json. That it goes on when all is as agreed is what
// every landing of landScript.test.mjs shows (landWorld.mjs has the agreed values).
test("land.ps1 itself: the faults stop it with one line and the line's kind, before anything changes; so does a config.json that is not there", { timeout: 120_000 }, async t => {
  const world = await makeWorld(t)
  world.branch('feat', { 'feature.txt': 'feat\n' })
  const config = join(world.main, '.git', 'config')
  const good = readFileSync(config, 'utf8')
  const refs = () => git(world.remote, 'for-each-ref')
  const before = refs()
  const breaks = () => {
    git(world.main, 'config', 'remote.origin.url', join(world.root, 'elsewhere.git'))
    git(world.main, 'config', 'user.name', 'Gardener')
    git(world.main, 'config', 'core.worktree', world.main)
    git(world.main, 'config', 'core.bare', 'true')
  }
  for (const [name, change, says] of [
    ['a damaged config', breaks, [/core\.bare is true: it must be false; core\.worktree is /, /; origin is .*elsewhere\.git: it must be .*remote\.git; /, /the author is Gardener <land@test\.invalid>: it must be Land Test <land@test\.invalid>\. /]],
    ['no config.json', () => rmSync(world.agreedFile), [/as agreed: config\.json has no gitCheck\.origin: .*; config\.json has no gitCheck\.author/]],
  ]) {
    change()
    const damaged = readFileSync(config, 'utf8')
    const out = await world.land('feat', '-By', 'a chat')
    const said = out.out.split(/\r?\n/).filter(one => one.startsWith('refused: '))
    assert.equal(said.length, 1, name + ', one line: ' + out.out)
    for (const one of says) assert.match(said[0], one, name)
    assert.match(said[0], /Chat 1 repairs it \(nothing was changed\)$/, name)
    assert.notEqual(out.status, 0, name)
    const line = world.landings().at(-1)
    assert.deepEqual([line.result, line.kind, line.after, line.gateLog ?? null], ['refused', 'repo-fault', null, null], name)
    assert.equal(readFileSync(config, 'utf8'), damaged, name + ': the check only reads')
    writeFileSync(config, good)
    assert.deepEqual([refs(), existsSync(join(world.data, 'landing.lock')), git(world.main, 'rev-parse', 'HEAD')], [before, false, world.before], name)
  }
})
