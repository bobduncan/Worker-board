// F147 part 1: the two helpers that cut program starts in the tests. test/gitFixture.mjs copies made-up repositories built once per file;
// test/psHost.mjs runs the tests' PowerShell looks in a pool of long-lived PowerShells.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { copyTemplate, removeCopy, templateOf } from './gitFixture.mjs'
import { psHost, psPool } from './psHost.mjs'

const windows = { skip: process.platform !== 'win32' ? 'Windows only' : false }
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', '-c', 'core.autocrlf=false', '-C', dir, ...args], { encoding: 'utf8', windowsHide: true }).trim()

/** A bare remote and a clone of it with one commit pushed, in `root`. */
async function build(root) {
  git(root, 'init', '-q', '--bare', '-b', 'main', join(root, 'remote.git'))
  git(root, 'clone', '-q', join(root, 'remote.git'), join(root, 'work'))
  await writeFile(join(root, 'work', 'a.txt'), 'a\n')
  git(join(root, 'work'), 'add', '-A')
  git(join(root, 'work'), 'commit', '-q', '-m', 'a')
  git(join(root, 'work'), 'push', '-q', 'origin', 'HEAD:main')
  return { head: git(join(root, 'work'), 'rev-parse', 'HEAD') }
}

test('gitFixture: one build per name, also when asked at the same time; each copy is the same repositories at its own place, its remote its own', async t => {
  let builds = 0
  const counted = async root => { builds += 1; return build(root) }
  const [one, again] = await Promise.all([templateOf('helpers-test', counted), templateOf('helpers-test', counted)])
  assert.equal(builds, 1)
  assert.equal(one, again)
  const copies = []
  for (const name of ['first', 'second']) {
    const to = await mkdtemp(join(tmpdir(), `fixture-${name}-`))
    t.after(() => removeCopy(to))
    await copyTemplate(one, to)
    copies.push(to)
  }
  for (const to of copies) {
    const work = join(to, 'work')
    assert.equal(git(work, 'rev-parse', 'HEAD'), one.head)
    const url = git(work, 'remote', 'get-url', 'origin')
    assert.equal(url.replaceAll('\\', '/').toLowerCase(), join(to, 'remote.git').replaceAll('\\', '/').toLowerCase(), 'the copy\'s remote is its own')
    assert.ok(!(await readFile(join(work, '.git', 'config'), 'utf8')).includes(one.dir), 'no path of the template is left')
    // A push from one copy reaches its own remote only.
    await writeFile(join(work, `${copies.indexOf(to)}.txt`), 'x\n')
    git(work, 'add', '-A')
    git(work, 'commit', '-q', '-m', 'mine')
    git(work, 'push', '-q', 'origin', 'HEAD:main')
    assert.equal(git(join(to, 'remote.git'), 'rev-parse', 'main'), git(work, 'rev-parse', 'HEAD'))
  }
  assert.equal(git(join(one.dir, 'remote.git'), 'rev-parse', 'main'), one.head, 'the template is never changed')
  assert.notEqual(git(join(copies[0], 'remote.git'), 'rev-parse', 'main'), git(join(copies[1], 'remote.git'), 'rev-parse', 'main'))
  assert.ok(existsSync(one.dir))
})

test('psHost: answers each command\'s output, nothing one command sets is seen by the next, a failing command fails alone', windows, async t => {
  const host = psHost()
  t.after(() => host.close())
  assert.equal(await host.run('$x = 41; $x + 1'), '42')
  assert.equal(await host.run('"[$x]"'), '[]', 'a scope of its own')
  assert.equal(await host.run('@(1, 2, 3) | ForEach-Object { $_ * 2 }'), '2\r\n4\r\n6'.replaceAll('\r\n', process.platform === 'win32' ? '\r\n' : '\n'))
  await assert.rejects(host.run('throw "no"'), /PowerShell failed: no/)
  assert.equal(await host.run('Write-Error "only on stderr" -ErrorAction SilentlyContinue; "out"'), 'out', 'stdout only, as before')
  assert.equal(await host.run('"ü and €"'), 'ü and €')
})

test('psHost: a command that does not answer in time fails, and the next call gets a new PowerShell', windows, async t => {
  const host = psHost({ timeoutMs: 1500 })
  t.after(() => host.close())
  await assert.rejects(host.run('Start-Sleep -Seconds 20; "late"'), /did not answer within 1500 ms/)
  assert.equal(await host.run('"again"'), 'again')
})

test('psPool: looks at the same time take a host each; one after the other reuse the first', async () => {
  const made = []
  const make = () => {
    const host = { calls: 0, run: async command => { host.calls += 1; await new Promise(done => setTimeout(done, 30)); return command }, close: () => {} }
    made.push(host)
    return host
  }
  const pool = psPool({ make })
  assert.deepEqual(await Promise.all([pool.run('a'), pool.run('b'), pool.run('c')]), ['a', 'b', 'c'])
  assert.equal(pool.size(), 3)
  await pool.run('d')
  await pool.run('e')
  assert.equal(pool.size(), 3, 'no new host for calls one after the other')
  assert.equal(made[0].calls, 3)
})
