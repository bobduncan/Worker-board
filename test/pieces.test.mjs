// F131: a long yield: job keeps each piece's result (tools/pieces.mjs). Each test has a small repository and a results folder of its own.
// The kills are real: a process of its own ends itself at each point, and the next start has to go on from what it left.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { answerOf, runPieces } from '../tools/pieces.mjs'
import { removeDir } from './tempDir.mjs'

const TOOL = pathToFileURL(join(import.meta.dirname, '..', 'tools', 'pieces.mjs')).href
/** Both line endings, a byte order mark, and no line break at the end: what a text round trip would spoil. */
const MIXED = Buffer.from('﻿one\r\ntwo\nthree\r\nfour', 'utf8')

/** Runs a program and waits for it without holding up the other tests: as spawnSync gives it back. */
const runProgram = (program, args, more = {}) => new Promise((done) => {
  const child = execFile(program, args, { windowsHide: true, ...more }, (error, stdout, stderr) => done({ status: child.exitCode, signal: child.signalCode, stdout, stderr, error: typeof error?.code === 'string' ? error : undefined }))
})
const NAMED = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com']
async function git(folder, ...args) {
  const ran = await runProgram('git', ['-C', folder, ...NAMED, ...args])
  assert.equal(ran.status, 0, ran.stderr)
  return ran.stdout.trim()
}
async function commit(repo, files = {}) {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text)
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-q', '--allow-empty', '-m', 'a change')
}
/** The same at once, for the seam (nothing waits for it). */
function gitNow(folder, ...args) {
  const ran = spawnSync('git', ['-C', folder, ...NAMED, ...args], { encoding: 'utf8', windowsHide: true })
  assert.equal(ran.status, 0, ran.stderr)
}
// The tests wait for git and for processes of their own, so they go side by side; each has its own folders.
const cases = []
const test = (name, run) => cases.push([name, run])
const newRoot = () => realpathSync.native(mkdtempSync(join(tmpdir(), 'pieces-')))
// One repository for all tests, made once: each test gets a copy of it (three times faster than one of its own).
const MADE = newRoot()
after(() => removeDir(MADE))
await git(MADE, 'init', '-q')
await commit(MADE, { '.gitattributes': '* -text\n', 'a.txt': 'let a = 1\nlet b = 2\n', 'b.txt': 'if (b) stop()\n', 'mixed.txt': MIXED })
/** A repository with a few files, a results folder beside it (not made yet) and a job's script. */
function world(t) {
  const root = newRoot()
  t.after(() => removeDir(root))
  const [repo, results, script] = ['repo', 'results', 'job.mjs'].map(one => join(root, one))
  cpSync(MADE, repo, { recursive: true })
  writeFileSync(script, '// the job\n')
  return { root, repo, results, script }
}
const yes = (text, more = {}) => ({ answer: true, ok: true, text, ...more })
const good = (name, text = `${name} is right`) => ({ name, run: () => yes(text) })
/** One start: what it gives back, its lines (`text`), and what ran, in that order (`ran`). */
async function start(w, { pieces = [good('one'), good('two'), good('three')], control = () => yes('control'), ...more } = {}) {
  const [lines, ran] = [[], []]
  const noting = (name, run) => (...args) => {
    ran.push(name)
    return run(...args)
  }
  const out = await runPieces({
    folder: w.repo, results: w.results, script: w.script, say: line => lines.push(line), control: noting('control', control),
    pieces: pieces.map(one => ({ ...one, run: noting(one.name, one.run) })), ...more,
  })
  return { ...out, text: lines.join('\n'), ran }
}
const savedFiles = w => readdirSync(w.results).filter(name => name.endsWith('.json')).map(name => join(w.results, name))
const savedOf = (w, piece) => savedFiles(w).find(file => readFileSync(file, 'utf8').includes(`"piece":"${piece}"`))
const ALL = ['control', 'one', 'two', 'three']

test('a second start runs the control again and keeps every result, and says that it is kept and from when', async (t) => {
  const w = world(t)
  const pieces = [good('one'), { name: 'two', run: () => yes('two is wrong', { ok: false }) }]
  const before = Date.now()
  const first = await start(w, { pieces })
  assert.deepEqual(first.ran, ['control', 'one', 'two'])
  assert.deepEqual(first.pieces, [
    { name: 'one', answer: true, ok: true, text: 'one is right', limit: false, kept: null },
    { name: 'two', answer: true, ok: false, text: 'two is wrong', limit: false, kept: null },
  ])
  assert.equal(first.code, 1, 'a piece is wrong')
  assert.match(first.text, /2 pieces: 2 run now, 0 kept, 0 without an answer, 0 caught by a time limit; 1 wrong/)
  assert.doesNotMatch(first.text, /kept from/)

  const second = await start(w, { pieces: [...pieces].map(one => ({ ...one, run: () => assert.fail('it was kept') })) })
  assert.deepEqual(second.ran, ['control'])
  assert.deepEqual(second.pieces.map(one => ({ ...one, kept: null })), first.pieces)
  for (const one of second.pieces) assert.ok(Date.parse(one.kept) >= before - 1 && Date.parse(one.kept) <= Date.now(), one.kept)
  assert.equal(second.code, 1, 'a kept wrong result is still wrong')
  assert.match(second.text, /^ok +one: one is right \(kept from \d{4}-\d\d-\d\dT[\d:.]+Z\)$/m)
  assert.match(second.text, /^WRONG +two: two is wrong \(kept from /m)
  assert.match(second.text, /2 pieces: 0 run now, 2 kept \(from \S+Z to \S+Z\), 0 without an answer, 0 caught by a time limit; 1 wrong/)
})

test('everything right ends with 0, kept or not', async (t) => {
  const w = world(t)
  assert.equal((await start(w)).code, 0)
  assert.equal((await start(w)).code, 0)
})

const CHANGE = { file: 'a.txt', from: 'a = 1', to: 'a = 4' }
for (const [what, why, different] of [
  ['the commit', /not used: 2 \(another commit\)/, w => commit(w.repo, { 'new.txt': 'new' })],
  ['the commit, with the same files', /not used: 2 \(another commit\)/, w => commit(w.repo)],
  ['the script', /not used: 2 \(another script\)/, w => writeFileSync(w.script, '// another job\n')],
  ['a file the script reads', /not used: 2 \(another script\)/, w => writeFileSync(join(w.root, 'list.json'), 'new')],
  ['the script and the commit', /not used: 2 \(another commit, another script\)/, async (w) => { await commit(w.repo); writeFileSync(w.script, '// another job\n') }],
  ['a piece more', /not used: 2 \(another list of pieces\)/, (w, pieces) => pieces.push(good('three'))],
  ['a piece less', /not used: 1 \(another list of pieces\)/, (w, pieces) => pieces.pop()],
  ['the order', /not used: 2 \(another list of pieces\)/, (w, pieces) => pieces.reverse()],
  ['what a piece changes', /not used: 2 \(another list of pieces\)/, (w, pieces) => { pieces[1] = { ...pieces[1], changes: [{ ...CHANGE, to: 'a = 5' }] } }],
]) {
  test(`with ${what} different, every piece runs again, and it says why`, async (t) => {
    const w = world(t)
    const script = [w.script, join(w.root, 'list.json')]
    writeFileSync(script[1], 'old')
    const pieces = [good('one'), { ...good('two'), changes: [CHANGE] }]
    await start(w, { script, pieces })
    await different(w, pieces)
    const second = await start(w, { script, pieces })
    assert.deepEqual(second.ran, ['control', ...pieces.map(one => one.name)])
    assert.ok(second.pieces.every(one => one.kept === null))
    assert.match(second.text, why)
    assert.deepEqual((await start(w, { script, pieces })).ran, ['control'], 'and what it then saved counts')
  })
}

test('a result of another version of the helper does not count', async (t) => {
  const w = world(t)
  await start(w)
  for (const file of savedFiles(w)) {
    const one = JSON.parse(readFileSync(file, 'utf8'))
    assert.ok(one.of.helper.length >= 32, 'a hash of its text')
    writeFileSync(file, JSON.stringify({ ...one, of: { ...one.of, helper: one.of.helper.replace(/^./, first => (first === '0' ? '1' : '0')) } }))
  }
  const second = await start(w)
  assert.deepEqual(second.ran, ALL)
  assert.match(second.text, /another version of pieces\.mjs/)
})

for (const [what, dirty] of [
  ['a changed file', w => writeFileSync(join(w.repo, 'b.txt'), 'changed')],
  ['a new file that git does not know', w => writeFileSync(join(w.repo, 'new.txt'), 'new')],
  ['a new file in a new folder', w => { mkdirSync(join(w.repo, 'deep')); writeFileSync(join(w.repo, 'deep', 'new.txt'), 'new') }],
  ['a staged change', async (w) => { writeFileSync(join(w.repo, 'b.txt'), 'changed'); await git(w.repo, 'add', '-A') }],
]) {
  test(`with ${what} in the worktree nothing is kept and nothing is saved, and it says why`, async (t) => {
    const w = world(t)
    await start(w)
    const was = savedFiles(w).map(file => readFileSync(file, 'utf8'))
    await dirty(w)
    const second = await start(w)
    assert.deepEqual(second.ran, ALL)
    assert.ok(second.pieces.every(one => one.kept === null))
    assert.match(second.text, /not clean \(.*(?:b\.txt|new\.txt).*\).*nothing is kept/)
    assert.deepEqual(savedFiles(w).map(file => readFileSync(file, 'utf8')), was, 'the results of the clean commit stay as they were')
    await git(w.repo, 'stash', '-u', '-q')
    assert.deepEqual((await start(w)).ran, ['control'], 'and count again for the same commit, clean')
  })
}

test('a worktree that is not clean and a piece that changes files: refused before anything runs', async (t) => {
  const w = world(t)
  const changes = [{ file: 'a.txt', from: 'a = 1', to: 'a = 4' }]
  for (const [file, text] of [['b.txt', 'changed'], ['a.txt', 'let a = 1\n'], ['new.txt', 'new']]) {
    writeFileSync(join(w.repo, file), text)
    await assert.rejects(() => start(w, { control: () => assert.fail('the control must not run'), pieces: [good('one'), { ...good('two'), changes }] }), new RegExp(`not clean \\(.*${file.replace('.', '\\.')}.*\\).*changes files`))
    assert.equal(readFileSync(join(w.repo, file), 'utf8'), text)
    await git(w.repo, 'stash', '-u', '-q')
  }
  assert.equal((await start(w, { pieces: [good('one'), { ...good('two'), changes }] })).code, 0, 'clean again, it runs')
})

test('a saved result that is empty, half written or odd never counts: its piece runs again', async (t) => {
  const w = world(t)
  const odd = one => JSON.stringify(one)
  const ways = {
    empty: () => '',
    half: one => odd(one).slice(0, -5),
    zeros: one => '\0'.repeat(odd(one).length),
    null: () => 'null',
    list: () => '[]',
    noIdentity: one => odd({ ...one, of: undefined }),
    nullIdentity: one => odd({ ...one, of: null }),
    moreIdentity: one => odd({ ...one, of: { ...one.of, more: 1 } }),
    lessIdentity: one => odd({ ...one, of: { commit: one.of.commit } }),
    otherPiece: one => odd({ ...one, piece: 'right' }),
    okInWords: one => odd({ ...one, ok: 'true' }),
    noOk: one => odd({ ...one, ok: undefined }),
    noLimit: one => odd({ ...one, limit: undefined }),
    noText: one => odd({ ...one, text: undefined }),
    noTime: one => odd({ ...one, at: undefined }),
    badTime: one => odd({ ...one, at: 'yesterday' }),
  }
  const pieces = ['right', ...Object.keys(ways)].map(name => good(name))
  await start(w, { pieces })
  for (const [name, spoil] of Object.entries(ways)) {
    const file = savedOf(w, name)
    writeFileSync(file, spoil(JSON.parse(readFileSync(file, 'utf8'))))
  }
  const second = await start(w, { pieces })
  assert.deepEqual(second.ran, ['control', ...Object.keys(ways)], 'all but the one that is right')
  assert.equal(second.pieces.filter(one => one.kept !== null).length, 1)
  assert.match(second.text, /not used: \d+ \(cannot be read\), \d+ \(not a whole result of its piece\)/)
  assert.deepEqual((await start(w, { pieces })).ran, ['control'])
})

test('a folder in place of a result never counts, and that its result cannot be saved is said', async (t) => {
  const w = world(t)
  await start(w)
  const file = savedOf(w, 'one')
  rmSync(file)
  mkdirSync(file)
  for (let again = 0; again < 2; again += 1) {
    const now = await start(w)
    assert.deepEqual(now.ran, ['control', 'one'])
    assert.match(now.text, /one: not saved \(/)
    assert.equal(now.code, 0, 'it has its answer')
  }
})

test('a new file that was not moved into place is no result', async (t) => {
  const w = world(t)
  await start(w)
  const text = readFileSync(savedOf(w, 'one'), 'utf8')
  const file = savedOf(w, 'one')
  rmSync(file)
  writeFileSync(`${file}.1234.new`, text)
  assert.deepEqual((await start(w)).ran, ['control', 'one'])
})

test('a piece that gives anything but a whole answer has none: it is not saved, is named, and runs again', async (t) => {
  const w = world(t)
  const none = {
    null: () => null,
    nothing: () => undefined,
    words: () => 'ok',
    notSaid: () => ({ ok: true, text: 'done' }),
    inWords: () => yes('done', { answer: 'true' }),
    noVerdict: () => yes('done', { ok: undefined }),
    verdictInWords: () => yes('done', { ok: 'yes' }),
    noText: () => yes(5),
    limitInWords: () => yes('done', { limit: 'yes' }),
    saysNo: () => ({ answer: false, ok: false, text: 'the run was stopped' }),
    saysNoButRight: () => ({ answer: false, ok: true, text: 'half of it' }),
    error: () => { throw new Error('it broke') },
    refused: async () => { throw new Error('it was refused') },
  }
  const names = Object.keys(none)
  const pieces = [good('first'), ...names.map(name => ({ name, run: none[name] })), good('last')]
  const first = await start(w, { pieces })
  assert.deepEqual(first.ran, ['control', 'first', ...names, 'last'], 'the others run')
  assert.deepEqual(first.pieces.filter(one => !one.answer).map(one => one.name), names)
  assert.equal(first.code, 1)
  for (const name of names) assert.match(first.text, new RegExp(`^NO ANSWER +${name}: .`, 'm'))
  for (const [name, words] of [['saysNo', 'the run was stopped'], ['saysNoButRight', 'half of it'], ['error', '.*it broke'], ['refused', '.*it was refused']]) assert.match(first.text, new RegExp(`^NO ANSWER +${name}: ${words}$`, 'm'))
  assert.match(first.text, /15 pieces: 15 run now, 0 kept, 13 without an answer, 0 caught by a time limit; 0 wrong/)
  assert.equal(savedFiles(w).length, 2)
  const second = await start(w, { pieces })
  assert.deepEqual(second.ran, ['control', ...names])
  assert.match(second.text, /15 pieces: 13 run now, 2 kept \(from \S+ to \S+\), 13 without an answer, 0 caught by a time limit; 0 wrong/)
})

test('a result that a time limit caught is shown as that, also when it is kept', async (t) => {
  const w = world(t)
  const pieces = [good('one'), { name: 'two', run: () => yes('it waits', { limit: true }) }]
  const first = await start(w, { pieces })
  assert.equal(first.code, 0)
  assert.equal(first.pieces[1].limit, true)
  assert.match(first.text, /^ok +two: it waits \(caught by a time limit\)$/m)
  assert.doesNotMatch(first.text, /one:.*time limit/)
  assert.match(first.text, /2 pieces: 2 run now, 0 kept, 0 without an answer, 1 caught by a time limit; 0 wrong/)
  const second = await start(w, { pieces })
  assert.equal(second.pieces[1].limit, true)
  assert.match(second.text, /^ok +two: it waits \(caught by a time limit\) \(kept from \S+Z\)$/m)
  assert.match(second.text, /2 pieces: 0 run now, 2 kept \(from \S+ to \S+\), 0 without an answer, 1 caught by a time limit; 0 wrong/)
})

for (const [what, control] of [
  ['red', () => yes('two tests failed', { ok: false })],
  ['without an answer', () => null],
  ['without an answer, but with a good verdict', () => ({ answer: false, ok: true, text: 'half of it' })],
  ['an error', () => { throw new Error('it broke') }],
]) {
  test(`a control that is ${what}: no saved result counts and no piece runs`, async (t) => {
    const w = world(t)
    await start(w)
    const second = await start(w, { control })
    assert.deepEqual(second.ran, ['control'])
    assert.deepEqual(second.pieces, [])
    assert.equal(second.code, 1)
    assert.match(second.text, /control.*(?:two tests failed|no answer|half of it|it broke).*nothing counts/is)
    assert.doesNotMatch(second.text, /kept from/)
    assert.deepEqual((await start(w)).ran, ['control'], 'a green control makes the saved ones count again')
  })
}

test('a piece that changes files has its changes while it runs and only then, to the byte', async (t) => {
  const w = world(t)
  const read = name => readFileSync(join(w.repo, name))
  const seen = []
  const look = text => () => {
    seen.push(Object.fromEntries(['a.txt', 'b.txt', 'mixed.txt'].map(name => [name, read(name).toString('utf8')])))
    return yes(text)
  }
  const was = Object.fromEntries(['a.txt', 'b.txt', 'mixed.txt'].map(name => [name, read(name)]))
  const pieces = [
    { name: 'one', run: look('one'), changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 11' }, { file: 'a.txt', from: 'b = 2', to: 'b = 22' }, { file: 'b.txt', from: 'stop()', to: '$& go()' }] },
    { name: 'two', run: look('two'), changes: [{ file: 'mixed.txt', from: 'one\ntwo', to: 'ONE\nTWO' }] },
    { name: 'three', run: look('three') },
  ]
  const out = await start(w, { pieces })
  assert.equal(out.code, 0, out.text)
  assert.equal(seen[0]['a.txt'], 'let a = 11\nlet b = 22\n')
  assert.equal(seen[0]['b.txt'], 'if (b) $& go()\n', 'its text is taken as it is')
  assert.equal(seen[1]['mixed.txt'], '﻿ONE\r\nTWO\nthree\r\nfour', 'only the part that changes: every other byte stays')
  assert.deepEqual(seen[2], Object.fromEntries(Object.entries(was).map(([name, bytes]) => [name, bytes.toString('utf8')])))
  for (const [name, bytes] of Object.entries(was)) assert.ok(read(name).equals(bytes), `${name} is as it was`)
  assert.equal(await git(w.repo, 'status', '--porcelain'), '')
  assert.deepEqual((await start(w, { pieces })).ran, ['control'])
})

for (const [what, changes] of [
  ['not there', [{ file: 'a.txt', from: 'nowhere', to: 'x' }]],
  ['there twice', [{ file: 'a.txt', from: 'let', to: 'x' }]],
  ['the same as what it becomes', [{ file: 'a.txt', from: 'a = 1', to: 'a = 1' }]],
  ['in a file that is not there', [{ file: 'none.txt', from: 'a', to: 'b' }]],
  ['in a file outside the worktree', [{ file: '../job.mjs', from: 'job', to: 'x' }]],
]) {
  test(`a change whose text is ${what} is refused before anything runs`, async (t) => {
    const w = world(t)
    await assert.rejects(() => start(w, { control: () => assert.fail('the control must not run'), pieces: [good('one'), { ...good('two'), changes }] }), /two/)
    assert.equal(await git(w.repo, 'status', '--porcelain'), '')
    assert.equal(readFileSync(w.script, 'utf8'), '// the job\n')
  })
}

test('a piece that breaks has its changes put back, too', async (t) => {
  const w = world(t)
  const out = await start(w, { pieces: [{ name: 'one', run: () => { throw new Error('it broke') }, changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 9' }] }, good('two')] })
  assert.deepEqual(out.ran, ['control', 'one', 'two'])
  assert.equal(await git(w.repo, 'status', '--porcelain'), '')
})

const MOVES = [
  ['a new commit', /the commit/, w => gitNow(w.repo, 'commit', '-q', '--allow-empty', '-m', 'later')],
  ['another file changed', /not as it was \(b\.txt\)/, w => writeFileSync(join(w.repo, 'b.txt'), 'changed')],
  ['a new file', /not as it was \(new\.txt\)/, w => writeFileSync(join(w.repo, 'new.txt'), 'new')],
  ['the script changed', /the script/, w => writeFileSync(w.script, '// later\n')],
]
for (const [what, why, move] of MOVES) {
  test(`${what} while a piece runs: its result is not saved, the rest does not run, and it says why`, async (t) => {
    const w = world(t)
    const pieces = [good('one'), { name: 'two', run: () => { move(w); return yes('done') } }, good('three')]
    const out = await start(w, { pieces })
    assert.deepEqual(out.ran, ['control', 'one', 'two'])
    assert.equal(out.code, 1)
    assert.match(out.text, why)
    assert.equal(savedOf(w, 'two'), undefined)
    assert.ok(savedOf(w, 'one'), 'what ended before it stays')
  })
  test(`${what} while a piece that changes files runs: its result is not saved, and its changes are put back`, async (t) => {
    const w = world(t)
    const pieces = [good('one'), { name: 'two', run: () => { move(w, 'b.txt'); return yes('done') }, changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 6' }] }, good('three')]
    const run = () => start(w, { pieces })
    if (what === 'a new commit') {
      // The commit may have taken the change with it, so it is nobody's to put back.
      await assert.rejects(run, /left alone/)
      return
    }
    const out = await run()
    assert.deepEqual(out.ran, ['control', 'one', 'two'])
    assert.equal(out.code, 1)
    assert.match(out.text, why)
    assert.equal(savedOf(w, 'two'), undefined)
    assert.equal(readFileSync(join(w.repo, 'a.txt'), 'utf8'), 'let a = 1\nlet b = 2\n')
  })
  test(`${what} between two pieces: the next piece does not run, and it says why`, async (t) => {
    const w = world(t)
    const out = await start(w, { at: (point, piece) => { if (point === 'saved' && piece === 'one') move(w) } })
    assert.deepEqual(out.ran, ['control', 'one'])
    assert.equal(out.code, 1)
    assert.match(out.text, why)
  })
  test(`${what} while the control runs: nothing counts and nothing else runs`, async (t) => {
    const w = world(t)
    await start(w)
    const out = await start(w, { control: () => { move(w); return yes('green') } })
    assert.deepEqual(out.ran, ['control'])
    assert.equal(out.code, 1)
    assert.match(out.text, why)
  })
}

test('a file that pieces change has other line endings before the next piece (git calls it clean): that piece does not run', async (t) => {
  const w = world(t)
  await commit(w.repo, { '.gitattributes': '* -text\neol.txt text\n' })
  await commit(w.repo, { 'eol.txt': 'one\ntwo\n' })
  const pieces = [good('one'), { ...good('two'), changes: [{ file: 'eol.txt', from: 'two', to: 'TWO' }] }]
  const out = await start(w, { pieces, at: (point, piece) => {
    if (point !== 'saved' || piece !== 'one') return
    writeFileSync(join(w.repo, 'eol.txt'), 'one\r\ntwo\r\n')
    gitNow(w.repo, 'add', 'eol.txt') // its content for git is the same, and now git knows it
  } })
  assert.equal(await git(w.repo, 'status', '--porcelain'), '', 'git sees no change')
  assert.deepEqual(out.ran, ['control', 'one'])
  assert.equal(out.code, 1)
  assert.match(out.text, /eol\.txt/)
  assert.equal(readFileSync(join(w.repo, 'eol.txt'), 'utf8'), 'one\r\ntwo\r\n', 'it is left as it is')
})

test('a file that a piece changes and that another program changes meanwhile is left alone, now and at the next start', async (t) => {
  const w = world(t)
  const file = join(w.repo, 'a.txt')
  const pieces = [{ name: 'one', run: () => { writeFileSync(file, 'someone else'); return yes('done') }, changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 7' }] }, good('two')]
  await assert.rejects(() => start(w, { pieces }), /a\.txt.*neither/s)
  assert.equal(readFileSync(file, 'utf8'), 'someone else')
  assert.equal(savedOf(w, 'one'), undefined)
  await assert.rejects(() => start(w, { control: () => assert.fail('the control must not run') }), /a\.txt.*neither/s)
  assert.equal(readFileSync(file, 'utf8'), 'someone else')
})

// The points of a piece that changes two files, in their order. At each one a start of its own ends itself, as a go-live's kill does.
const POINTS = ['control', 'noted', 'changed1', 'changed2', 'ran', 'back1', 'back2', 'unnoted', 'written', 'saved']
const CHANGES = [{ file: 'a.txt', from: 'a = 1', to: 'a = 8' }, { file: 'mixed.txt', from: 'three', to: 'THREE' }]
const JOB = (w, point) => `
import { runPieces } from ${JSON.stringify(TOOL)}
import { appendFileSync } from 'node:fs'
const ran = name => appendFileSync(${JSON.stringify(join(w.root, 'ran.txt'))}, name + '\\n')
const die = ${JSON.stringify(point)}
const piece = (name, changes) => ({ name, changes, run: () => { ran(name); return { answer: true, ok: true, text: name } } })
await runPieces({
  folder: ${JSON.stringify(w.repo)}, results: ${JSON.stringify(w.results)}, script: ${JSON.stringify(w.script)}, say: line => console.log(line),
  control: () => ({ answer: true, ok: true, text: 'green' }),
  pieces: [piece('one'), piece('two', ${JSON.stringify(CHANGES)}), piece('three')],
  at: (point, name, n = '') => {
    if (point + n !== die || (point !== 'control' && name !== 'two')) return
    process.kill(process.pid, 'SIGKILL')
    for (;;);
  },
})
`
const deadPieces = [good('one', 'one'), { ...good('two', 'two'), changes: CHANGES }, good('three', 'three')]
/** A start in a process of its own that ends itself at `point`. */
async function killed(w, point) {
  const file = join(w.root, `killed-${point}.mjs`)
  writeFileSync(file, JOB(w, point))
  const ran = await runProgram(process.execPath, [file], { timeout: 30_000 })
  assert.equal(ran.error, undefined)
  assert.notEqual(ran.status, 0, `it reached ${point}: ${ran.stdout}${ran.stderr}`)
  assert.doesNotMatch(ran.stdout, /pieces: /, 'it did not end by itself')
}
for (const point of POINTS) {
  test(`killed at "${point}": the next start puts back what it left, and every result is right and whole`, async (t) => {
    const w = world(t)
    await killed(w, point)
    const now = await start(w, { pieces: deadPieces })
    assert.ok(readFileSync(join(w.repo, 'mixed.txt')).equals(MIXED))
    assert.equal(readFileSync(join(w.repo, 'a.txt'), 'utf8'), 'let a = 1\nlet b = 2\n')
    assert.equal(await git(w.repo, 'status', '--porcelain'), '')
    assert.equal(now.code, 0, now.text)
    assert.deepEqual(now.pieces.map(one => [one.answer, one.ok, one.text]), ['one', 'two', 'three'].map(text => [true, true, text]))
    assert.equal(now.ran[0], 'control')
    // What ended and was moved into place is kept; what did not, runs again, also when its new file was already written.
    const kept = point === 'control' ? [] : point === 'saved' ? ['one', 'two'] : ['one']
    assert.deepEqual(now.pieces.filter(one => one.kept !== null).map(one => one.name), kept)
    assert.deepEqual(now.ran.slice(1), ['one', 'two', 'three'].filter(name => !kept.includes(name)))
    if (/^(?:noted|changed|ran|back|unnoted)/.test(point) && point !== 'unnoted') assert.match(now.text, /put back/)
    else assert.doesNotMatch(now.text, /put back/)
    assert.deepEqual((await start(w, { pieces: deadPieces })).ran, ['control'])
  })
}

for (const [what, spoil, left] of [
  ['someone changed the file since', w => writeFileSync(join(w.repo, 'a.txt'), 'someone else'), 'someone else'],
  ['only one of the two files is one of its own changes', w => writeFileSync(join(w.repo, 'mixed.txt'), 'someone else'), 'let a = 8\nlet b = 2\n'],
  ['the commit moved', w => git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'later'), 'let a = 8\nlet b = 2\n'],
  ['its note cannot be read', w => writeFileSync(join(w.results, readdirSync(w.results).find(name => name.startsWith('changing'))), '{"half'), 'let a = 8\nlet b = 2\n'],
]) {
  test(`a killed start left a change, but ${what}: nothing is put back and nothing runs`, async (t) => {
    const w = world(t)
    await killed(w, 'ran')
    await spoil(w)
    for (let again = 0; again < 2; again += 1) {
      await assert.rejects(() => start(w, { pieces: deadPieces, control: () => assert.fail('the control must not run') }), /left alone/)
      assert.equal(readFileSync(join(w.repo, 'a.txt'), 'utf8'), left)
    }
  })
}

test('a killed start left a change in another worktree: nothing is put back or run, and its own worktree still can', async (t) => {
  const [w, other] = [world(t), world(t)]
  await killed(w, 'ran')
  await git(other.repo, 'fetch', '-q', w.repo, 'HEAD')
  await git(other.repo, 'reset', '-q', '--hard', 'FETCH_HEAD')
  await assert.rejects(() => start({ ...w, repo: other.repo }, { pieces: deadPieces, control: () => assert.fail('the control must not run') }), /left alone/)
  assert.equal(readFileSync(join(w.repo, 'a.txt'), 'utf8'), 'let a = 8\nlet b = 2\n')
  const now = await start(w, { pieces: deadPieces })
  assert.match(now.text, /put back/)
  assert.equal(await git(w.repo, 'status', '--porcelain'), '')
})

test('a killed start of another script or list is put back as well', async (t) => {
  const w = world(t)
  await killed(w, 'ran')
  writeFileSync(w.script, '// another job\n')
  const now = await start(w)
  assert.match(now.text, /put back/)
  assert.equal(await git(w.repo, 'status', '--porcelain'), '')
})

/** A start whose one piece runs and waits until `go()`; `first` is how it ends. */
async function waitingStart(w) {
  let [go, began] = []
  const waiting = new Promise((resolve) => { go = resolve })
  const running = new Promise((resolve) => { began = resolve })
  const first = start(w, { pieces: [{ name: 'one', run: async () => { began(); await waiting; return yes('one') } }] })
  // Not only `running`: a start that ends without running its piece must not hang the test.
  await Promise.race([running, first.then(() => assert.fail('it ended before its piece ran'))])
  return { first, go }
}
for (const [what, second] of [
  ['the same job', w => w],
  ['another job in the same worktree', w => ({ ...w, results: join(w.root, 'other-results') })],
  ['the same results with another worktree', (w, other) => ({ ...w, repo: other.repo })],
  ['the same worktree by another spelling', w => ({ ...w, repo: join(w.repo, '..', 'repo', '.'), results: join(w.root, 'other-results') })],
]) {
  test(`two starts at once (${what}): the second one stops before anything runs, and can start once the first has ended`, async (t) => {
    const w = world(t)
    const other = second(w, what.includes('another worktree') ? world(t) : null)
    const { first, go } = await waitingStart(w)
    try {
      await assert.rejects(() => start(other, { control: () => assert.fail('the control must not run') }), error => /^another start (?:works in|saves in) \S.*: process \d+, .*job\.mjs, since \d{4}-\d\d-\d\dT\S+Z$/.test(error.message) && error.message.includes(`process ${process.pid},`))
    } finally {
      go()
    }
    assert.equal((await first).code, 0)
    assert.deepEqual((await start(other)).ran, ALL)
  })
}

for (const [what, spoil] of [
  ['cannot be read', file => writeFileSync(file, '{"half')],
  ['names a process that has ended', (file, note) => writeFileSync(file, JSON.stringify({ ...note, pid: spawnSync(process.execPath, ['-e', '']).pid }))],
  ['is gone', file => rmSync(file)],
]) {
  test(`two starts at once: the second one stops and says that it is not known who has it, when that note ${what}`, async (t) => {
    const w = world(t)
    const { first, go } = await waitingStart(w)
    try {
      const textOf = (file) => {
        try {
          return readFileSync(file, 'utf8')
        } catch (error) {
          return `gone meanwhile: ${error.code}`
        }
      }
      const notes = readdirSync(tmpdir()).filter(name => /^pieces-[0-9a-f]+\.json$/.test(name)).map(name => join(tmpdir(), name)).filter(file => textOf(file).includes(JSON.stringify(w.root).slice(1, -1)))
      assert.equal(notes.length, 2, 'one for the worktree, one for the results')
      for (const file of notes) spoil(file, JSON.parse(readFileSync(file, 'utf8')))
      await assert.rejects(() => start(w, { control: () => assert.fail('the control must not run') }), /^Error: another start .*: it is not known which$/)
    } finally {
      go()
    }
    assert.equal((await first).code, 0)
  })
}

test('a start that failed lets the next one go', async (t) => {
  const w = world(t)
  await assert.rejects(() => start(w, { pieces: [{ ...good('one'), changes: [{ file: 'a.txt', from: 'nowhere', to: 'x' }] }] }))
  assert.deepEqual((await start(w)).ran, ALL)
})

for (const [what, more] of [
  ['results inside the worktree', w => ({ results: join(w.repo, 'results') })],
  ['the worktree itself as the results folder', w => ({ results: w.repo })],
  ['no pieces', () => ({ pieces: [] })],
  ['two pieces of one name', () => ({ pieces: [good('one'), good('one')] })],
  ['a piece without a name', () => ({ pieces: [good('')] })],
  ['no control', () => ({ control: null })],
  ['a folder that is no worktree', w => ({ folder: w.root })],
  ['a script that is not there', w => ({ script: join(w.root, 'none.mjs') })],
]) {
  test(`${what} is refused before anything runs`, async (t) => {
    const w = world(t)
    const ran = []
    const { pieces = [good('one')], control = () => { ran.push('control'); return yes('green') }, ...rest } = more(w)
    await assert.rejects(() => runPieces({ folder: w.repo, results: w.results, script: w.script, say: () => {}, control, pieces: pieces.map(one => ({ ...one, run: () => { ran.push(one.name); return yes('fine') } })), ...rest }))
    assert.deepEqual(ran, [])
    assert.equal(await git(w.repo, 'status', '--porcelain'), '')
  })
}

const RAN = { status: 0, signal: null, stdout: '', stderr: '' }
const summary = (fail, cancelled = 0) => `✔ a test\nℹ tests ${fail + cancelled + 3}\nℹ pass 3\nℹ fail ${fail}\nℹ cancelled ${cancelled}\n`
const failing = (...cases) => `\n✖ failing tests:\n${cases.map(([name, why]) => `\ntest at test\\a.test.mjs:1:1\n✖ ${name} (12.5ms)\n  ${why}\n`).join('')}`
const WRONG = 'AssertionError [ERR_ASSERTION]: 1 !== 2'
const LIMIT = "'test timed out after 1000ms'"

test('a run of tests has an answer only when its summary says it: passed, or its tests failed', () => {
  const failed = { ...RAN, status: 1, stdout: `${summary(1)}${failing(['a case', WRONG])}` }
  assert.deepEqual(answerOf({ ...RAN, stdout: summary(0) }), { answer: true, ok: true, text: 'green', limit: false })
  assert.equal(answerOf({ ...RAN, stderr: summary(0) }).ok, true, 'also on stderr')
  assert.deepEqual(answerOf(failed), { answer: true, ok: false, text: 'the summary says fail 1', limit: false })
  for (const [what, ran] of [
    ['every failure is a timeout', { ...RAN, status: 1, stdout: `${summary(1)}${failing(['a case', LIMIT])}` }],
    ['a test was cancelled', { ...RAN, status: 1, stdout: summary(0, 1) }],
    ['no summary', { ...RAN, status: 1, stdout: '✖ a test\n' }],
    ['nothing at all', RAN],
    ['another end than its summary says', { ...RAN, status: 7, stdout: summary(0) }],
    ['stopped', { ...RAN, status: null, signal: 'SIGTERM', stdout: summary(0) }],
    ['stopped after it failed', { ...failed, status: null, signal: 'SIGTERM' }],
    ['stopped with a code as well', { ...failed, signal: 'SIGTERM' }],
    ['its time was up', { ...failed, status: null, error: Object.assign(new Error('spawnSync timed out'), { code: 'ETIMEDOUT' }) }],
    ['it could not be read', { ...failed, error: new Error('too much output') }],
    ['no exit code', { ...RAN, status: null, stdout: summary(0) }],
  ]) {
    const got = answerOf(ran)
    assert.equal(got.answer, false, what)
    assert.equal(got.limit, false, what)
    assert.ok(typeof got.text === 'string' && got.text !== '', `${what}: says why`)
    assert.equal(answerOf(ran, { limits: ['another case'] }).answer, false, `${what}, with another case named`)
  }
  assert.match(answerOf({ ...failed, error: Object.assign(new Error('spawnSync timed out'), { code: 'ETIMEDOUT' }) }).text, /timed out/)
})

test('only a named test that its own time limit caught is an answer, and only when the run ended by itself', () => {
  const limits = ['it waits', 'it waits too']
  const of = (...cases) => ({ ...RAN, status: 1, stdout: `${summary(0, cases.length)}${failing(...cases)}` })
  assert.deepEqual(answerOf(of(['it waits', LIMIT]), { limits }), { answer: true, ok: false, text: 'caught by a time limit: it waits', limit: true })
  assert.deepEqual(answerOf(of(['it waits', LIMIT], ['it waits too', LIMIT]), { limits }), { answer: true, ok: false, text: 'caught by a time limit: it waits, it waits too', limit: true })
  for (const [what, ran] of [
    ['another test', of(['something else', LIMIT])],
    ['a name that only begins the same', of(['it waits longer', LIMIT])],
    ['a named one and another one', of(['it waits', LIMIT], ['something else', LIMIT])],
    ['a named one that was cancelled', of(['it waits', "'test did not finish before its parent and was cancelled'"])],
    ['a named one and a cancelled one', of(['it waits', LIMIT], ['it waits too', "'test did not finish before its parent and was cancelled'"])],
    ['a named one whose own words say it', of(['it waits', "Error: the fake server timed out after 1000ms"])],
    ['no failures listed', { ...RAN, status: 1, stdout: summary(0, 1) }],
    ['without its summary', { ...RAN, status: 1, stdout: failing(['it waits', LIMIT]) }],
    ['stopped from outside', { ...of(['it waits', LIMIT]), status: null, signal: 'SIGTERM' }],
    ['its whole time was up', { ...of(['it waits', LIMIT]), status: null, error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }],
    ['a stall that tools/test.mjs ended', { ...of(['it waits', LIMIT]), stdout: `${of(['it waits', LIMIT]).stdout}\nstalled: no test output for 15 minutes; files still open: none named\n` }],
    ['another code than failed tests have', { ...of(['it waits', LIMIT]), status: 7 }],
  ]) {
    const got = answerOf(ran, { limits })
    assert.deepEqual([got.answer, got.limit], [false, false], what)
  }
  assert.equal(answerOf(of(['it waits', LIMIT])).answer, false, 'nothing is named')
  // With another test that really failed it is the tests' failure, whatever else timed out.
  const both = { ...RAN, status: 1, stdout: `${summary(1, 1)}${failing(['a case', WRONG], ['it waits', LIMIT])}` }
  assert.deepEqual(answerOf(both, { limits }), { answer: true, ok: false, text: 'the summary says fail 1', limit: false })
  assert.equal(answerOf({ ...RAN, stdout: summary(0) }, { limits }).ok, true)
})

test('the same with a real run of node --test: a test and a group that wait for good, one that fails, one that passes', async (t) => {
  const w = world(t)
  const { NODE_TEST_CONTEXT: _context, ...env } = process.env
  let made = 0
  const run = (code) => {
    const file = join(w.root, `real${made += 1}.test.mjs`)
    writeFileSync(file, `import test from 'node:test'\nconst wait = () => new Promise(resolve => setTimeout(resolve, 5000).unref())\nconst keep = setTimeout(() => {}, 1500)\n${code}\n`)
    return runProgram(process.execPath, ['--test', '--test-reporter=spec', file], { env, timeout: 30_000 })
  }
  const waits = await run("test('it waits', { timeout: 300 }, wait)\ntest('it passes', () => {})")
  assert.equal(answerOf(waits).answer, false, waits.stdout)
  assert.deepEqual(answerOf(waits, { limits: ['it waits'] }), { answer: true, ok: false, text: 'caught by a time limit: it waits', limit: true }, waits.stdout)
  assert.equal(answerOf(waits, { limits: ['it passes'] }).answer, false)
  const group = await run("test('a group', { timeout: 300 }, async (t) => { await t.test('it waits', wait) })")
  assert.equal(answerOf(group, { limits: ['it waits'] }).answer, false, `the inner one was cancelled: ${group.stdout}`)
  const fails = await run("test('it fails', () => { throw new Error('no') })\ntest('it waits', { timeout: 300 }, wait)")
  assert.deepEqual(answerOf(fails, { limits: ['it waits'] }), { answer: true, ok: false, text: 'the summary says fail 1', limit: false }, fails.stdout)
  const green = await run("test('it passes', () => {})")
  assert.deepEqual(answerOf(green, { limits: ['it waits'] }), { answer: true, ok: true, text: 'green', limit: false }, green.stdout)
})

describe('pieces.mjs', { concurrency: 8 }, () => {
  for (const [name, run] of cases) it(name, run)
})
