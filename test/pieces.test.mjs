// F131: a long yield: job keeps each piece's result (tools/pieces.mjs). Each test has a small repository and a results folder of its own.
// The kills are real: a process of its own ends itself at each point, and the next start has to go on from what it left.

import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { ANSWER_RULE, answerOf, declarationsOf, GAVE_WAY_CODE, resultOf, ruleParts, runPieces, savedResult } from '../tools/pieces.mjs'
import { removeDir } from './tempDir.mjs'

const TOOL = pathToFileURL(join(import.meta.dirname, '..', 'tools', 'pieces.mjs')).href
/** Both line endings, a byte order mark, a byte that is no text and no line break at the end: what a round trip through text would spoil. */
const MIXED = Buffer.concat([Buffer.from('\ufeffone\r\ntwo\nthree\r\nfour', 'utf8'), Buffer.from([0xff])])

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
/**
 * B1845: the queue's signal of the run this file runs under stays out: under any yield: run HEAVY_RUN_PIECES reaches this process,
 * and runPieces would add its "not taken (it runs inside a test)" line to every start's text. A test that wants it gives `env`.
 */
const { HEAVY_RUN_PIECES: _queueSignal, ...UNSIGNALLED } = process.env
/** One start: what it gives back, its lines (`text`), and what ran, in that order (`ran`). */
async function start(w, { pieces = [good('one'), good('two')], control = () => yes('control'), env = UNSIGNALLED, ...more } = {}) {
  const [lines, ran] = [[], []]
  const noting = (name, run) => (...args) => {
    ran.push(name)
    return run(...args)
  }
  const out = await runPieces({
    folder: w.repo, results: w.results, script: w.script, say: line => lines.push(line), control: noting('control', control),
    pieces: pieces.map(one => ({ ...one, run: noting(one.name, one.run) })), env, ...more,
  })
  return { ...out, text: lines.join('\n'), ran }
}
const savedFiles = w => readdirSync(w.results).filter(name => name.endsWith('.json')).map(name => join(w.results, name))
const savedOf = (w, piece) => savedFiles(w).find(file => readFileSync(file, 'utf8').includes(`"piece":"${piece}"`))
const ALL = ['control', 'one', 'two']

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

test('with the commit, the script, what it reads or the list of pieces different, every piece runs again, and it says why', async (t) => {
  const w = world(t)
  const script = [w.script, join(w.root, 'list.json')]
  writeFileSync(script[1], 'old')
  const change = { file: 'a.txt', from: 'a = 1', to: 'a = 4' }
  const pieces = [good('one')]
  await start(w, { script, pieces })
  // Each one differs from the one before it, whose results are the saved ones.
  for (const [what, why, different] of [
    ['the commit', '1 (another commit)', () => commit(w.repo, { 'new.txt': 'new' })],
    ['the commit, with the same files', '1 (another commit)', () => commit(w.repo)],
    ['the script', '1 (another script)', () => writeFileSync(w.script, '// another job\n')],
    ['a file the script reads', '1 (another script)', () => writeFileSync(script[1], 'new')],
    ['where the text of two files begins', '1 (another script)', () => { writeFileSync(w.script, '// another job\nn'); writeFileSync(script[1], 'ew') }],
    ['the script and the commit', '1 (another commit, another script)', async () => { await commit(w.repo); writeFileSync(w.script, '// a third job\n') }],
    ['a piece more', '1 (another list of pieces)', () => pieces.push({ ...good('two'), changes: [change] })],
    ['the order', '2 (another list of pieces)', () => pieces.reverse()],
    ['what a piece changes', '2 (another list of pieces)', () => { pieces.find(one => one.name === 'two').changes = [{ ...change, to: 'a = 5' }] }],
    ['the name of another piece', '1 (another list of pieces)', () => { pieces.find(one => one.name === 'one').name = 'first' }],
    ['a piece less', '1 (another list of pieces)', () => pieces.pop()],
  ]) {
    await different()
    const now = await start(w, { script, pieces })
    assert.deepEqual(now.ran, ['control', ...pieces.map(one => one.name)], what)
    assert.ok(now.pieces.every(one => one.kept === null), what)
    assert.ok(now.text.includes(`not used: ${why}:`), `${what}: ${now.text}`)
  }
  assert.deepEqual((await start(w, { script, pieces })).ran, ['control'], 'and what it then saved counts')
})

test('a result of another version of the helper does not count', async (t) => {
  const w = world(t)
  const pieces = [good('one')]
  await start(w, { pieces })
  for (const file of savedFiles(w)) {
    const one = JSON.parse(readFileSync(file, 'utf8'))
    assert.ok(one.of.helper.length >= 32, 'a hash of its text')
    writeFileSync(file, JSON.stringify({ ...one, of: { ...one.of, helper: one.of.helper.replace(/^./, first => (first === '0' ? '1' : '0')) } }))
  }
  const second = await start(w, { pieces })
  assert.deepEqual(second.ran, ['control', 'one'])
  assert.match(second.text, /another version of the rule that judges an answer \(in pieces\.mjs or src\/landing\.mjs\)/)
})

/** A copy of the helper and of what it imports, in a folder of its own (a board's checkout), and a job there that runs in a process of its own. */
function ownHelper(w) {
  const top = join(w.root, 'board')
  const helper = join(import.meta.dirname, '..')
  for (const file of ['tools/pieces.mjs', 'src/landing.mjs', 'src/gitEnv.mjs']) {
    mkdirSync(join(top, file, '..'), { recursive: true })
    cpSync(join(helper, file), join(top, file))
  }
  const run = async (before = '') => {
    writeFileSync(w.script, `import { writeFileSync } from 'node:fs'
${before}
const { runPieces } = await import(${JSON.stringify(pathToFileURL(join(top, 'tools', 'pieces.mjs')).href)})
const ran = []
const yes = name => () => { ran.push(name); return { answer: true, ok: true, text: name } }
const out = await runPieces({ folder: ${JSON.stringify(w.repo)}, results: ${JSON.stringify(w.results)}, script: ${JSON.stringify(join(w.root, 'list.json'))}, control: yes('control'), pieces: [{ name: 'one', run: yes('one') }] })
console.log('ran: ' + ran.join(' '))
process.exitCode = out.code
`)
    return runProgram(process.execPath, [w.script], { timeout: 30_000 })
  }
  writeFileSync(join(w.root, 'list.json'), '[]')
  return { top, run }
}

test('B1806: a go-live that changes src/landing.mjs or pieces.mjs but not the rule that judges an answer keeps the results; a change of the rule drops them, and it says why', async (t) => {
  const w = world(t)
  const { top, run } = ownHelper(w)
  const ran = async () => {
    const { stdout, stderr } = await run()
    return [/^ran: (.*)$/m.exec(stdout)?.[1] ?? `${stdout}${stderr}`, stdout.includes('not used: 1 (another version of the rule that judges an answer (in pieces.mjs or src/landing.mjs)): those pieces run again')]
  }
  const change = (file, from, to) => {
    const text = readFileSync(join(top, file), 'utf8')
    assert.equal(text.split(from).length, 2, `one place in ${file}: ${from}`)
    writeFileSync(join(top, file), text.split(from).join(to))
  }
  assert.deepEqual(await ran(), ['control one', false])
  assert.deepEqual(await ran(), ['control', false], 'the same texts: it is kept')
  // What a landing changes most of the time: another function of the same files, a comment between them.
  change('src/landing.mjs', 'const pad = number => String(number).padStart(2, \'0\')', 'const pad = number => String(number).padStart(2, \'0\') // two digits')
  change('tools/pieces.mjs', '      if (left > 0 && BUSY.test(error.code)) await nap(50)', '      if (left > 0 && BUSY.test(error.code)) await nap(60)')
  for (const file of ['src/landing.mjs', 'tools/pieces.mjs']) writeFileSync(join(top, file), `// a note\n${readFileSync(join(top, file), 'utf8')}// another note\n`)
  assert.deepEqual(await ran(), ['control', false], 'the rule is the same: every result is kept')
  for (const [file, from, to] of [
    ['src/landing.mjs', "return { ok: true, why: null }\n}", "return { ok: true, why: null, green: true }\n}"],
    ['tools/pieces.mjs', "if (verdict.ok && (casesOf(output, cwd).length === 0 || ranNone(output))) return none('no case ran')", "if (verdict.ok && (casesOf(output, cwd).length === 0 || ranNone(output))) return none('no case ran at all')"],
  ]) {
    change(file, from, to)
    assert.deepEqual(await ran(), ['control one', true], file)
    assert.deepEqual(await ran(), ['control', false], `${file}: what it then saved counts`)
  }
})

test('B1806: the version of the rule changes with each of its parts and with what they call, and with nothing else in the two files', async (t) => {
  const root = newRoot()
  t.after(() => removeDir(root))
  const board = join(import.meta.dirname, '..')
  let made = 0
  /** ANSWER_RULE of a copy of the two files with `changes` made (each `[file, from, to]`, `from` once in it). */
  const versionWith = async (...changes) => {
    const top = join(root, `copy${made += 1}`)
    for (const file of ['tools/pieces.mjs', 'src/landing.mjs', 'src/gitEnv.mjs']) {
      mkdirSync(join(top, file, '..'), { recursive: true })
      cpSync(join(board, file), join(top, file))
    }
    for (const [file, from, to] of changes) {
      const text = readFileSync(join(top, file), 'utf8')
      assert.equal(text.split(from).length, 2, `one place in ${file}: ${from}`)
      writeFileSync(join(top, file), text.split(from).join(to))
    }
    return (await import(pathToFileURL(join(top, 'tools', 'pieces.mjs')).href)).ANSWER_RULE
  }
  assert.equal(await versionWith(), ANSWER_RULE, 'a copy has the same version')
  const parts = {
    'answerOf': ['tools/pieces.mjs', "return none('no case ran')", "return none('no case ran at all')"],
    'caught': ['tools/pieces.mjs', 'if (got.limit) return { ...got, ok: true }', 'if (got.limit === true) return { ...got, ok: true }'],
    'resultOf': ['tools/pieces.mjs', 'text: `an error: ${error?.message ?? error}`', 'text: `an error, ${error?.message ?? error}`'],
    'savedResult (it reads a saved result)': ['tools/pieces.mjs', "return { why: 'cannot be read' }", "return { why: 'cannot be read at all' }"],
    'tapSuite (what casesOf calls)': ['tools/pieces.mjs', 'lines.slice(n + 1, n + 40)', 'lines.slice(n + 1, n + 50)'],
    'limitOf (what answerOf calls)': ['tools/pieces.mjs', "'test timed out after \\d+ms'", "'test timed out after \\d+ ?ms'"],
    'gatePassed': ['src/landing.mjs', "return { ok: true, why: null }\n}", "return { ok: true, why: null, green: true }\n}"],
    'failuresOf': ['src/landing.mjs', '/^✖ failing tests:\\s*$/.test(line)', '/^✖ failing tests:\\s*$/i.test(line)'],
    'stripAnsi': ['src/landing.mjs', "[ -/]*[@-~]/g, '')", "[ -/]*[@-~]?/g, '')"],
    'summaryLine (what gatePassed calls)': ['src/landing.mjs', '/^(?:ℹ|#) fail (\\d+)\\s*$/', '/^(?:ℹ|#) fail +(\\d+)\\s*$/'],
    'LIMIT_WORDS (what failureKind calls)': ['src/landing.mjs', '|\\bcancelled\\b/i', '|\\bcancelled\\b|\\baborted\\b/i'],
  }
  for (const [name, change] of Object.entries(parts)) assert.notEqual(await versionWith(change), ANSWER_RULE, `a change in ${name} gives another version`)
  // A helper that a part starts to call is in the rule by itself.
  const helper = ['src/landing.mjs', "return { ok: true, why: null }\n}", "return { ok: twice(1) === 2, why: null }\n}"]
  const [one, two] = [await versionWith(helper, ['src/landing.mjs', 'export const stripAnsi', 'const twice = n => n * 2\nexport const stripAnsi']), await versionWith(helper, ['src/landing.mjs', 'export const stripAnsi', 'const twice = n => n + n\nexport const stripAnsi'])]
  assert.notEqual(one, two, 'a change in a helper that gatePassed calls gives another version')
  // A helper of src/landing.mjs that only a part of pieces.mjs calls (across the two files).
  const across = [['tools/pieces.mjs', "import { failuresOf, gatePassed, stripAnsi } from '../src/landing.mjs'", "import { failuresOf, gatePassed, hhmm, stripAnsi } from '../src/landing.mjs'"], ['tools/pieces.mjs', "return none('no case ran')", "return none(`no case ran (${hhmm(Date.now())})`)"]]
  assert.notEqual(await versionWith(...across, ['src/landing.mjs', 'export function hhmm(at) {', 'export function hhmm(at) {\n  void at']), await versionWith(...across), 'a change in hhmm, which answerOf calls, gives another version')
  const outside = {
    'a comment between declarations': [['src/landing.mjs', '// The gate.', '// The gate, and what it says.'], ['tools/pieces.mjs', '// F131 (2026-12-01)', '// F131 (2026-12-01, the first)']],
    'the comment above a part': [['src/landing.mjs', ' * Whether a gate run passed, from the WHOLE output', ' * Whether a gate run passed, read from the WHOLE output']],
    'another function of src/landing.mjs': [['src/landing.mjs', "const pad = number => String(number).padStart(2, '0')", "const pad = number => String(number).padStart(3, '0')"]],
    'runPieces and putWhole': [['tools/pieces.mjs', '`the control is right: ${controlled.text}`', '`the control is right, ${controlled.text}`'], ['tools/pieces.mjs', 'await nap(50)', 'await nap(60)']],
  }
  for (const [name, changes] of Object.entries(outside)) assert.equal(await versionWith(...changes), ANSWER_RULE, `${name}: the same version`)
})

test('B1806: declarationsOf reads each top-level declaration without the comment above it, and keeps a comment at a line\'s start inside a body', () => {
  const found = declarationsOf("import x from 'y'\n/** a */\nconst one = () => two()\nexport function two() {\n// a note at the line's start\n  return 2\n}\n// b\nexport const three = [\n  1,\n]\n")
  assert.deepEqual([...found], [['one', 'const one = () => two()'], ['two', "export function two() {\n// a note at the line's start\n  return 2\n}"], ['three', 'export const three = [\n  1,\n]']])
  for (const odd of ['const { a, b } = c', 'export const [a] = c', 'let a, b', 'const a = 1, b = 2', 'export const a = f(1), b = 2']) assert.throws(() => declarationsOf(`${odd}\n`), /a top-level declaration (?:whose name cannot be read|that names several)/, odd)
  for (const fine of ["const a = f(1, 2)", "const a = { b: 1, c: 2 }", "const a = 'x, y'", "const a = [1, 2] // b, c"]) assert.ok(declarationsOf(`${fine}\n`).has('a'), fine)
})

test('B1806: ruleParts follows what the roots call, also into the other file, and refuses a rule word it cannot follow', (t) => {
  const names = ruleParts().map(([file, name]) => `${file} ${name}`)
  for (const name of ['pieces.mjs answerOf', 'pieces.mjs caught', 'pieces.mjs casesOf', 'pieces.mjs savedResult', 'landing.mjs gatePassed', 'landing.mjs failuresOf', 'landing.mjs failureKind', 'landing.mjs LIMIT_WORDS']) assert.ok(names.includes(name), name)
  for (const name of ['pieces.mjs runPieces', 'pieces.mjs putWhole', 'landing.mjs landingKind', 'landing.mjs takeLock']) assert.ok(!names.includes(name), `not ${name}`)
  assert.throws(() => ruleParts(undefined, [['noSuchPart'], []]), /the rule's part noSuchPart is not in pieces\.mjs/)
  const root = newRoot()
  t.after(() => removeDir(root))
  const files = (a, b = 'export const helper = () => 1\n') => {
    writeFileSync(join(root, 'a.mjs'), a)
    writeFileSync(join(root, 'b.mjs'), b)
    return [join(root, 'a.mjs'), join(root, 'b.mjs')]
  }
  const of = (a, b) => ruleParts(files(a, b), [['root'], []]).map(([file, name]) => `${file} ${name}`)
  assert.deepEqual(of("import { helper } from './b.mjs'\nexport const root = () => helper()\n"), ['a.mjs root', 'b.mjs helper'], 'into the other file')
  assert.deepEqual(of("import { join } from 'node:path'\nexport const root = () => join()\n"), ['a.mjs root'], 'node\'s own is no part')
  assert.throws(() => of("import { helper } from './c.mjs'\nexport const root = () => helper()\n"), /a\.mjs: root uses helper, imported from \.\/c\.mjs: the rule's key cannot follow it/)
  assert.throws(() => of("import { helper as h } from './b.mjs'\nexport const root = () => h()\n"), /root uses h, imported under another name from \.\/b\.mjs/)
  assert.throws(() => of("import * as b from './b.mjs'\nexport const root = () => b.helper()\n"), /root uses b, imported under another name from \.\/b\.mjs/)
})

test('B1806: tools/pieces.mjs imports only node\'s own modules and the files of its rule (and gitEnv.mjs, for its side effect)', () => {
  const text = readFileSync(new URL(TOOL), 'utf8')
  const imports = [...text.matchAll(/^\s*(?:import|export)\s+(?:[^'"`;=(]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)].map(one => one[1])
  assert.doesNotMatch(text, /\b(?:require|createRequire)\s*\(|\bimport\s*\(/)
  assert.deepEqual(imports.filter(one => !one.startsWith('node:')).sort(), ['../src/gitEnv.mjs', '../src/landing.mjs'])
  assert.match(text, /^import '\.\.\/src\/gitEnv\.mjs'/m, 'gitEnv.mjs only for its side effect: no word of it can be a rule word')
})

/**
 * B1806: a job of its own (its script is the program node starts) with three pieces, and HEAVY_RUN_PIECES. `askIn`: the piece (or control) that
 * makes the queue's ask while it runs; `script`: 'self', 'second' (a list with its own file second) or another file (a job a piece starts);
 * `nested`: another job's script, which its control starts with the same signal.
 */
function signalJob(w, { askIn = null, script = 'self', nested = null } = {}) {
  const file = join(w.root, 'signal')
  const scripts = { self: 'import.meta.filename', second: `[${JSON.stringify(join(w.root, 'list.json'))}, import.meta.filename]` }
  writeFileSync(join(w.root, 'list.json'), '[]')
  writeFileSync(w.script, `import { spawnSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
const { runPieces } = await import(${JSON.stringify(TOOL)})
const ran = []
const one = name => () => {
  ran.push(name)
  if (name === 'control' && ${JSON.stringify(nested)} !== null) console.log('nested: ' + spawnSync(process.execPath, [${JSON.stringify(nested)}], { encoding: 'utf8', windowsHide: true }).stdout.split('\\n').join(' | '))
  if (name === ${JSON.stringify(askIn)}) writeFileSync(${JSON.stringify(`${file}.give-way`)}, '')
  return { answer: true, ok: true, text: name }
}
const out = await runPieces({ folder: ${JSON.stringify(w.repo)}, results: ${JSON.stringify(w.results)}, script: ${scripts[script] ?? JSON.stringify(script)}, control: one('control'), pieces: ['one', 'two', 'three'].map(name => ({ name, run: one(name) })), say: line => console.log('said: ' + line) })
console.log('ran: ' + ran.join(' '))
console.log('stopped: ' + out.stopped)
process.exitCode = out.code
`)
  const said = () => (existsSync(file) ? readFileSync(file, 'utf8') : null)
  /** `signal`: HEAVY_RUN_PIECES is set; `inTest`: NODE_TEST_CONTEXT stays (the job runs inside a test, as this file's own runs do). */
  const run = async ({ signal = true, inTest = false } = {}) => {
    const { HEAVY_RUN_PIECES: _pieces, NODE_TEST_CONTEXT: context, ...env } = process.env
    const got = await runProgram(process.execPath, [w.script], { timeout: 60_000, env: { ...env, ...(signal ? { HEAVY_RUN_PIECES: file } : {}), ...(inTest ? { NODE_TEST_CONTEXT: context ?? 'child' } : {}) } })
    const line = word => new RegExp(`^${word}: (.*)$`, 'm').exec(got.stdout)?.[1]
    return { code: got.status, ran: line('ran') ?? `${got.stdout}${got.stderr}`, stopped: line('stopped'), untaken: /^said: the queue's signal \(HEAVY_RUN_PIECES\) is not taken \((.*?)\)/m.exec(got.stdout)?.[1] ?? null, nested: line('nested') }
  }
  return { file, said, run, reset: () => rmSync(file, { force: true }) || rmSync(`${file}.give-way`, { force: true }) }
}

test('B1806: asked by the queue, a job gives way before its next piece, once it kept one in this start, and keeps what it kept; its next start runs only the rest', async (t) => {
  const w = world(t)
  const job = signalJob(w, { askIn: 'one' })
  const first = await job.run()
  assert.deepEqual([first.code, first.ran], [GAVE_WAY_CODE, 'control one'], 'asked while it ran one: it stopped before two')
  assert.match(first.stopped, /^gave way to a gate: what it kept stays/)
  assert.equal(job.said(), 'kept one\ngave way\n', 'it told the queue what it kept and that it gave way')
  job.reset()
  const next = await job.run({ signal: false })
  assert.deepEqual([next.code, next.ran], [0, 'control two three'], 'one is kept; nothing runs twice')
})

test('B1806: asked during its control, a job still runs and keeps one piece before it gives way, so it always gets on', async (t) => {
  const w = world(t)
  const job = signalJob(w, { askIn: 'control' })
  const first = await job.run()
  assert.deepEqual([first.code, first.ran, job.said()], [GAVE_WAY_CODE, 'control one', 'kept one\ngave way\n'])
})

test('B1806: never asked, a job runs every piece and says what it kept; one that a piece starts, a second one, or one inside a test leaves the queue\'s file alone and says so', async (t) => {
  const w = world(t)
  const job = signalJob(w)
  const all = await job.run()
  assert.deepEqual([all.code, all.ran, job.said(), all.untaken], [0, 'control one two three', 'kept one\nkept two\nkept three\n', null])
  // The file is made already (another job took it): asked or not, this one never looks.
  const other = world(t)
  const second = signalJob(other, { askIn: 'one' })
  writeFileSync(second.file, 'taken\n')
  const got = await second.run()
  assert.deepEqual([got.ran, second.said(), got.untaken], ['control one two three', 'taken\n', 'another job of this run took it'])
  // A job whose script is not the program node started (a job that a piece starts in its own process).
  const third = world(t)
  const nested = signalJob(third, { askIn: 'one', script: join(third.root, 'list.json') })
  const ran = await nested.run()
  assert.deepEqual([ran.ran, nested.said(), ran.untaken], ['control one two three', null, 'node did not start one of its scripts'])
  // A job inside a test (NODE_TEST_CONTEXT): a test file that names itself as its script under a plain yield run.
  const fourth = world(t)
  const inTest = signalJob(fourth, { askIn: 'one' })
  const tested = await inTest.run({ inTest: true })
  assert.deepEqual([tested.ran, inTest.said(), tested.untaken], ['control one two three', null, 'it runs inside a test'])
})

test('B1806: a job whose own file is not first in its list of scripts takes the signal too', async (t) => {
  const w = world(t)
  const job = signalJob(w, { askIn: 'one', script: 'second' })
  const got = await job.run()
  assert.deepEqual([got.code, got.ran, job.said(), got.untaken], [GAVE_WAY_CODE, 'control one', 'kept one\ngave way\n', null])
})

test('B1806: a job that its control starts finds the signal taken: the outer job keeps it, and gives way when asked', async (t) => {
  const inner = world(t)
  const innerJob = signalJob(inner)
  const w = world(t)
  const job = signalJob(w, { askIn: 'one', nested: inner.script })
  const got = await job.run()
  assert.match(got.nested, /said: the queue's signal \(HEAVY_RUN_PIECES\) is not taken \(another job of this run took it\)/, 'the nested job left it alone')
  assert.deepEqual([got.code, got.ran, job.said()], [GAVE_WAY_CODE, 'control one', 'kept one\ngave way\n'], 'the outer job kept it and gave way')
  assert.equal(innerJob.said(), null)
})

test('with a rule file that changed while the job started it is refused, before the control and before anything is put back', async (t) => {
  const w = world(t)
  const { top, run } = ownHelper(w)
  await killed(w, 'ran')
  const left = () => [readFileSync(join(w.repo, 'a.txt'), 'utf8'), readFileSync(join(w.repo, 'mixed.txt'), 'latin1'), ...readdirSync(w.results).sort()]
  const was = left()
  assert.ok(was[0].includes('a = 8') && was.includes('changing.note'), 'a killed start left its change')
  for (const file of ['src/landing.mjs', 'tools/pieces.mjs']) {
    const path = JSON.stringify(join(top, file))
    const { status, stdout, stderr } = await run(`import { readFileSync } from 'node:fs'\nwriteFileSync(${path}, readFileSync(${path}))`)
    assert.notEqual(status, 0, file)
    assert.match(stderr, new RegExp(`Error: ${file.replace(/^.*\//, '')} changed while this job started \\(a go-live\\): start it again`))
    assert.equal(stdout, '', `${file}: it says and runs nothing`)
    assert.deepEqual(left(), was, `${file}: nothing is put back`)
  }
  const next = await run()
  assert.match(next.stdout, /^put back what a start that was stopped had changed: a\.txt, mixed\.txt$/m)
  assert.match(next.stdout, /^ran: control one$/m, 'the next one starts')
  assert.equal(await git(w.repo, 'status', '--porcelain'), '')
})

test('src/landing.mjs, which judges the answers, imports only modules of node itself', () => {
  // Another import would be part of the rule that says what an answer is: then it must be in RULES (tools/pieces.mjs) as well.
  const text = readFileSync(join(import.meta.dirname, '..', 'src', 'landing.mjs'), 'utf8')
  const imports = [...text.matchAll(/^\s*(?:import|export)\s+(?:[^'"`;=(]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)].map(one => one[1])
  assert.doesNotMatch(text, /\b(?:import|require|createRequire)\s*\(/)
  assert.ok(imports.length > 0)
  assert.deepEqual(imports.filter(one => !one.startsWith('node:')), [])
})

test('a worktree that is not clean: nothing is kept or saved, and it says why; the saved results count again when it is clean', async (t) => {
  const w = world(t)
  const pieces = [good('one')]
  await start(w, { pieces })
  const was = savedFiles(w).map(file => readFileSync(file, 'utf8'))
  for (const [what, name, dirty] of [
    ['a changed file', 'b.txt', () => writeFileSync(join(w.repo, 'b.txt'), 'changed')],
    ['a new file', 'new.txt', () => writeFileSync(join(w.repo, 'new.txt'), 'new')],
    ['a new file in a new folder', 'deep/new.txt', () => { mkdirSync(join(w.repo, 'deep')); writeFileSync(join(w.repo, 'deep', 'new.txt'), 'new') }],
    ['a staged change', 'b.txt', async () => { writeFileSync(join(w.repo, 'b.txt'), 'changed'); await git(w.repo, 'add', '-A') }],
    ['a removed file', 'b.txt', () => rmSync(join(w.repo, 'b.txt'))],
  ]) {
    await dirty()
    const now = await start(w, { pieces })
    assert.deepEqual(now.ran, ['control', 'one'], what)
    assert.ok(now.pieces.every(one => one.kept === null), what)
    assert.ok(now.text.includes(`the worktree is not clean (${name}): nothing is kept or saved`), `${what}: ${now.text}`)
    assert.equal(now.code, 0, 'its answers still count for this start')
    assert.deepEqual(savedFiles(w).map(file => readFileSync(file, 'utf8')), was, what)
    await git(w.repo, 'stash', '-u', '-q')
  }
  assert.deepEqual((await start(w, { pieces })).ran, ['control'])
})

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
  const pieces = ['one', 'two', 'three'].map(name => good(name))
  await start(w, { pieces })
  const file = savedOf(w, 'one')
  const whole = JSON.parse(readFileSync(file, 'utf8'))
  const text = JSON.stringify(whole)
  const read = (written) => {
    writeFileSync(file, written)
    return savedResult(file, 'one', whole.of)
  }
  assert.equal(savedResult(join(w.results, 'none.json'), 'one', whole.of), null)
  for (const [what, written] of [['empty', ''], ['half', text.slice(0, -5)], ['zeros', '\0'.repeat(text.length)], ['null', 'null'], ['no identity', JSON.stringify({ ...whole, of: undefined })], ['null as the identity', JSON.stringify({ ...whole, of: null })]]) {
    assert.deepEqual(read(written), { why: 'cannot be read' }, what)
  }
  assert.deepEqual(read('[]'), { why: 'not a whole result of its piece' })
  for (const odd of [
    { piece: 'two' }, { ok: 'true' }, { ok: undefined }, { limit: undefined }, { text: undefined }, { at: undefined }, { at: 'yesterday' },
    { of: { ...whole.of, more: 1 } }, { of: { commit: whole.of.commit } },
  ]) {
    assert.deepEqual(read(JSON.stringify({ ...whole, ...odd })), { why: 'not a whole result of its piece' }, JSON.stringify(odd))
  }
  assert.deepEqual(read(text), { result: { answer: true, ok: true, text: 'one is right', limit: false, kept: whole.at } })

  writeFileSync(savedOf(w, 'two'), text.slice(0, -5))
  writeFileSync(savedOf(w, 'three'), JSON.stringify({ ...whole, piece: 'two' }))
  const second = await start(w, { pieces })
  assert.deepEqual(second.ran, ['control', 'two', 'three'], 'all but the one that is right')
  assert.equal(second.pieces.filter(one => one.kept !== null).length, 1)
  assert.match(second.text, /not used: 1 \(cannot be read\), 1 \(not a whole result of its piece\): those pieces run again/)
  assert.deepEqual((await start(w, { pieces })).ran, ['control'])
})

test('a folder in place of a result never counts, and that its result cannot be saved is said', async (t) => {
  const w = world(t)
  await start(w)
  const file = savedOf(w, 'one')
  rmSync(file)
  mkdirSync(file)
  const now = await start(w)
  assert.deepEqual(now.ran, ['control', 'one'])
  assert.match(now.text, /one: not saved \(/)
  assert.equal(now.code, 0, 'it has its answer')
  assert.deepEqual(readdirSync(w.results).filter(name => name.endsWith('.new')), [], 'its new file is gone')
  // What is only in its way for a moment (a virus scanner; here that folder) is waited for.
  const later = await start(w, { at: (point) => { if (point === 'written') setTimeout(() => rmSync(file, { recursive: true }), 150) } })
  assert.deepEqual(later.ran, ['control', 'one'])
  assert.doesNotMatch(later.text, /not saved/)
  assert.deepEqual((await start(w)).ran, ['control'])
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
  for (const [what, run, text = 'it gave no answer'] of [
    ['null', () => null],
    ['nothing', () => undefined],
    ['words', () => 'ok'],
    ['not said', () => ({ ok: true, text: 'done' })],
    ['said in words', () => yes('done', { answer: 'true' })],
    ['no verdict', () => yes('done', { ok: undefined })],
    ['a verdict in words', () => yes('done', { ok: 'yes' })],
    ['no text', () => yes(5)],
    ['a limit in words', () => yes('done', { limit: 'yes' })],
    ['it says so', () => ({ answer: false, ok: false, text: 'the run was stopped' }), 'the run was stopped'],
    ['it says so, with a good verdict', () => ({ answer: false, ok: true, text: 'half of it' }), 'half of it'],
    ['an error', () => { throw new Error('it broke') }, 'an error: it broke'],
    ['an error later', async () => { throw new Error('it was refused') }, 'an error: it was refused'],
    ['an error that is nothing', () => { throw undefined }, 'an error: undefined'],
  ]) {
    assert.deepEqual(await resultOf(run), { answer: false, ok: false, text, limit: false }, what)
  }
  const w = world(t)
  const pieces = [good('first'), { name: 'half', run: () => ({ answer: false, ok: true, text: 'half of it' }) }, { name: 'broken', run: async () => { throw new Error('it broke') } }, good('last')]
  const first = await start(w, { pieces })
  assert.deepEqual(first.ran, ['control', 'first', 'half', 'broken', 'last'], 'the others run')
  assert.deepEqual(first.pieces.map(one => one.answer), [true, false, false, true])
  assert.equal(first.code, 1)
  assert.match(first.text, /^NO ANSWER +half: half of it$/m)
  assert.match(first.text, /^NO ANSWER +broken: an error: it broke$/m)
  assert.match(first.text, /4 pieces: 4 run now, 0 kept, 2 without an answer, 0 caught by a time limit; 0 wrong/)
  assert.equal(savedFiles(w).length, 2)
  const second = await start(w, { pieces })
  assert.deepEqual(second.ran, ['control', 'half', 'broken'])
  assert.match(second.text, /4 pieces: 2 run now, 2 kept \(from \S+ to \S+\), 2 without an answer, 0 caught by a time limit; 0 wrong/)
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

test('a control that is red or has no answer: no saved result counts and no piece runs; a right one makes them count again', async (t) => {
  const w = world(t)
  await start(w)
  for (const [what, control, text] of [
    ['red', () => yes('two tests failed', { ok: false }), 'wrong: two tests failed'],
    ['without an answer', () => null, 'without an answer (no answer): it gave no answer'],
    ['without an answer, but with a good verdict', () => ({ answer: false, ok: true, text: 'half of it' }), 'without an answer (no answer): half of it'],
    ['an error', () => { throw new Error('it broke') }, 'without an answer (no answer): an error: it broke'],
  ]) {
    const now = await start(w, { control })
    assert.deepEqual(now.ran, ['control'], what)
    assert.deepEqual(now.pieces, [], what)
    assert.equal(now.code, 1, what)
    assert.equal(now.text, `the control is ${text}: nothing counts, and nothing else runs`, what)
  }
  assert.deepEqual((await start(w)).ran, ['control'])
})

test('B1845: under a yield: run (HEAVY_RUN_PIECES set) a test\'s start says the signal is not taken, and the control line stays the same', async (t) => {
  const w = world(t)
  const signal = join(w.root, 'run.lock.pieces-1-1')
  const env = { ...UNSIGNALLED, HEAVY_RUN_PIECES: signal, NODE_TEST_CONTEXT: 'child' }
  const red = await start(w, { control: () => yes('two tests failed', { ok: false }), env })
  assert.deepEqual([red.ran, red.code], [['control'], 1])
  assert.equal(red.text, [
    "the queue's signal (HEAVY_RUN_PIECES) is not taken (it runs inside a test): in a turn the queue keeps, this job cannot give way to a gate",
    'the control is wrong: two tests failed: nothing counts, and nothing else runs',
  ].join('\n'))
  assert.equal(existsSync(signal), false, 'a test never makes the queue\'s file')
  const plain = await start(w, { control: () => yes('two tests failed', { ok: false }) })
  assert.equal(plain.text, 'the control is wrong: two tests failed: nothing counts, and nothing else runs', 'without the signal: no such line')
})

test('a piece that changes files has its changes while it runs and only then, to the byte', async (t) => {
  const w = world(t)
  const read = name => readFileSync(join(w.repo, name))
  const seen = []
  const look = text => () => {
    seen.push(Object.fromEntries(['a.txt', 'b.txt', 'mixed.txt'].map(name => [name, read(name)])))
    return yes(text)
  }
  const was = Object.fromEntries(['a.txt', 'b.txt', 'mixed.txt'].map(name => [name, read(name)]))
  const mixed = (from, to) => Buffer.from(MIXED.toString('latin1').replace(from, to), 'latin1')
  const pieces = [
    { name: 'one', run: look('one'), changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 11' }, { file: 'a.txt', from: 'b = 2', to: 'b = 22' }, { file: 'b.txt', from: 'stop()', to: '$& gó()' }] },
    { name: 'two', run: look('two'), changes: [{ file: 'mixed.txt', from: 'one\ntwo', to: 'ONE\nTWO' }] },
    { name: 'three', run: look('three'), changes: [{ file: 'mixed.txt', from: 'two\nthree', to: 'TWO\nTHREE' }, { file: 'mixed.txt', from: 'four', to: 'four\nfive' }] },
    { name: 'four', run: look('four') },
  ]
  const out = await start(w, { pieces })
  assert.equal(out.code, 0, out.text)
  assert.equal(seen[0]['a.txt'].toString('utf8'), 'let a = 11\nlet b = 22\n')
  assert.equal(seen[0]['b.txt'].toString('utf8'), 'if (b) $& gó()\n', 'its text is taken as it is')
  assert.ok(seen[1]['mixed.txt'].equals(mixed('one\r\ntwo', 'ONE\r\nTWO')), 'the line ending of the part that changes; every other byte stays')
  assert.ok(seen[2]['mixed.txt'].equals(Buffer.from(mixed('two\nthree', 'TWO\nTHREE').toString('latin1').replace('four', 'four\r\nfive'), 'latin1')), 'that of the part, or of the file when the part has none')
  for (const [name, bytes] of Object.entries(was)) {
    assert.ok(seen[3][name].equals(bytes), `${name} is as it was for a piece without changes`)
    assert.ok(read(name).equals(bytes), `${name} is as it was`)
  }
  assert.equal(await git(w.repo, 'status', '--porcelain'), '')
  assert.deepEqual((await start(w, { pieces })).ran, ['control'])
})

for (const [what, changes, words] of [
  ['not there', [{ file: 'a.txt', from: 'nowhere', to: 'x' }], /two: its text is 0 times in a\.txt/],
  ['there twice', [{ file: 'a.txt', from: 'let', to: 'x' }], /two: its text is 2 times in a\.txt/],
  ['the same as what it becomes', [{ file: 'a.txt', from: 'a = 1', to: 'a = 1' }], /two: a change that changes nothing in a\.txt/],
  ['in a file that is not there', [{ file: 'none.txt', from: 'a', to: 'b' }], /two: none\.txt is not a file in the worktree/],
  ['in a file outside the worktree', [{ file: '../outside.txt', from: 'out', to: 'in' }], /two: \.\.\/outside\.txt is not a file in the worktree/],
]) {
  test(`a change whose text is ${what} is refused before anything runs`, async (t) => {
    const w = world(t)
    writeFileSync(join(w.root, 'outside.txt'), 'outside')
    await assert.rejects(() => start(w, { control: () => assert.fail('the control must not run'), pieces: [good('one'), { ...good('two'), changes }] }), words)
    assert.equal(await git(w.repo, 'status', '--porcelain'), '')
    assert.equal(readFileSync(join(w.root, 'outside.txt'), 'utf8'), 'outside')
  })
}

test('when putting back after a piece fails, the job ends with an error and a clear line, and the next start puts the rest back', async (t) => {
  const w = world(t)
  const changes = [{ file: 'a.txt', from: 'a = 1', to: 'a = 3' }, { file: 'b.txt', from: 'stop()', to: 'go()' }]
  const pieces = [good('one'), { ...good('two'), changes }, good('three')]
  const lines = []
  const at = (point, piece, n) => {
    if (point === 'back' && n === 1) throw new Error('the disk is full')
  }
  await assert.rejects(() => start(w, { pieces, at, say: line => lines.push(line) }), /the disk is full/)
  assert.match(lines.join('\n'), /^two: its changes could not be put back \(the disk is full\): the job stops here, and the note of them stays for the next start$/m)
  assert.doesNotMatch(lines.join('\n'), /^\w+ +two:|pieces: /m, 'no result, and no summary')
  assert.equal(savedOf(w, 'two'), undefined)
  assert.equal(readFileSync(join(w.repo, 'a.txt'), 'utf8'), 'let a = 1\nlet b = 2\n')
  assert.equal(readFileSync(join(w.repo, 'b.txt'), 'utf8'), 'if (b) go()\n')
  assert.ok(readdirSync(w.results).includes('changing.note'))
  const next = await start(w, { pieces })
  assert.match(next.text, /put back what a start that was stopped had changed: a\.txt, b\.txt/)
  assert.equal(next.code, 0, next.text)
  assert.deepEqual(next.ran, ['control', 'two', 'three'])
  assert.equal(await git(w.repo, 'status', '--porcelain'), '')
})

for (const [what, spoil, left] of [
  ['the note of its changes is gone', w => rmSync(join(w.results, 'changing.note')), 'let a = 3\nlet b = 2\n'],
  ['its file is a folder now', (w) => { rmSync(join(w.repo, 'a.txt')); mkdirSync(join(w.repo, 'a.txt')) }, null],
  ['its file is gone', w => rmSync(join(w.repo, 'a.txt')), null],
]) {
  test(`when ${what} after a piece, the job ends with an error and a clear line, and nothing is saved`, async (t) => {
    const w = world(t)
    const lines = []
    const pieces = [{ name: 'one', run: () => { spoil(w); return yes('done') }, changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 3' }] }, good('two')]
    await assert.rejects(() => start(w, { pieces, say: line => lines.push(line) }), /a\.txt/)
    const noted = readdirSync(w.results).includes('changing.note')
    assert.equal(noted, !what.startsWith('the note'))
    assert.match(lines.join('\n'), new RegExp(`^one: its changes could not be put back \\(.*a\\.txt.*\\): the job stops here${noted ? ', and the note of them stays for the next start' : ''}$`, 'm'))
    assert.equal(savedOf(w, 'one'), undefined)
    if (left !== null) assert.equal(readFileSync(join(w.repo, 'a.txt'), 'utf8'), left)
  })
}

// A start after a kill has loaded its modules, changed as they may be, before it can put anything back.
test('a piece that changes a file the script reads is refused before anything runs, however it is spelled', async (t) => {
  const w = world(t)
  const pieces = [good('one'), { ...good('two'), changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 3' }] }]
  for (const name of ['a.txt', 'A.TXT']) {
    await assert.rejects(() => start(w, { script: [w.script, join(w.repo, name)], pieces, control: () => assert.fail('the control must not run') }), /^Error: two: a\.txt is a file the script reads/)
  }
  assert.equal((await start(w, { script: [w.script, join(w.repo, 'b.txt')], pieces })).code, 0, 'another file of the worktree is fine')
})

test('with the helper itself in the worktree, a piece that changes files is refused before anything else', async (t) => {
  const w = world(t)
  // The real worktree of these tests: the text is in no file, so nothing could be changed in any case.
  const pieces = [good('one'), { ...good('two'), changes: [{ file: 'package.json', from: 'nowhere in it', to: 'x' }] }]
  await assert.rejects(() => start({ ...w, repo: join(import.meta.dirname, '..') }, { pieces, control: () => assert.fail('the control must not run') }), /^Error: two changes files, and pieces\.mjs is in that worktree itself/)
  assert.equal(existsSync(w.results), false, 'before it makes its folder')
})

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
    const pieces = [{ name: 'one', run: () => { move(w); return yes('done') }, changes: [{ file: 'a.txt', from: 'a = 1', to: 'a = 6' }] }, good('two')]
    const run = () => start(w, { pieces })
    if (what === 'a new commit') {
      // The commit may have taken the change with it, so it is nobody's to put back.
      await assert.rejects(run, /left alone/)
      return
    }
    const out = await run()
    assert.deepEqual(out.ran, ['control', 'one'])
    assert.equal(out.code, 1)
    assert.match(out.text, why)
    assert.equal(savedOf(w, 'one'), undefined)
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
    await start(w, { pieces: [good('one')] })
    const out = await start(w, { pieces: [good('one')], control: () => { move(w); return yes('green') } })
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
  pieces: [piece('one'), piece('two', ${JSON.stringify(CHANGES)})],
  at: (point, name, n = '') => {
    if (point + n !== die || (point !== 'control' && name !== 'two')) return
    process.kill(process.pid, 'SIGKILL')
    for (;;);
  },
})
`
const deadPieces = [good('one', 'one'), { ...good('two', 'two'), changes: CHANGES }]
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
    assert.deepEqual(now.pieces.map(one => [one.answer, one.ok, one.text]), ['one', 'two'].map(text => [true, true, text]))
    assert.equal(now.ran[0], 'control')
    // What ended and was moved into place is kept; what did not, runs again, also when its new file was already written.
    const kept = point === 'control' ? [] : point === 'saved' ? ['one', 'two'] : ['one']
    assert.deepEqual(now.pieces.filter(one => one.kept !== null).map(one => one.name), kept)
    assert.deepEqual(now.ran.slice(1), ['one', 'two'].filter(name => !kept.includes(name)))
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
  ['the same worktree by another spelling', w => ({ ...w, repo: w.repo.toUpperCase(), results: join(w.root, 'other-results') })],
  ['the same results by another spelling, with another worktree', (w, other) => ({ ...w, repo: other.repo, results: w.results.toUpperCase() })],
]) {
  test(`two starts at once (${what}): the second one stops before anything runs, and can start once the first has ended`, async (t) => {
    const w = world(t)
    const other = second(w, what.includes('another worktree') ? world(t) : null)
    const { first, go } = await waitingStart(w)
    try {
      await assert.rejects(() => start(other, { control: () => assert.fail('the control must not run') }), error => /^another start (?:works|saves) in \S+$/.test(error.message) && [w.repo, w.results].some(place => error.message.endsWith(` ${place}`)))
    } finally {
      go()
    }
    assert.equal((await first).code, 0)
    assert.deepEqual((await start(other)).ran, ALL)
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
  ['a folder inside a worktree', (w) => { mkdirSync(join(w.repo, 'deep')); return { folder: join(w.repo, 'deep') } }],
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

/** An answer without what only caught() reads (`by`, `files`). */
const core = ({ by: _by, files: _files, ...rest }) => rest
const RAN = { status: 0, signal: null, stdout: '', stderr: '' }
const summary = (fail, cancelled = 0) => `✔ a test (0.5ms)\nℹ tests ${fail + cancelled + 3}\nℹ pass 3\nℹ fail ${fail}\nℹ cancelled ${cancelled}\n`
const failing = (...cases) => `\n✖ failing tests:\n${cases.map(([name, why]) => `\ntest at test\\a.test.mjs:1:1\n✖ ${name} (12.5ms)\n  ${why}\n`).join('')}`
const WRONG = 'AssertionError [ERR_ASSERTION]: 1 !== 2'
const LIMIT = "'test timed out after 1000ms'"

test('a run of tests has an answer only when its summary says it: passed, or its tests failed', () => {
  const failed = { ...RAN, status: 1, stdout: `${summary(1)}${failing(['a case', WRONG])}` }
  assert.deepEqual(answerOf({ ...RAN, stdout: summary(0) }), { answer: true, ok: true, text: 'green', limit: false })
  assert.equal(answerOf({ ...RAN, stderr: summary(0) }).ok, true, 'also on stderr')
  assert.deepEqual(core(answerOf(failed)), { answer: true, ok: false, text: 'the summary says fail 1', limit: false })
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

// F132: a go-live calls these the tests' failure, but a job has only text, and a mutant that a slow PC seems to catch is a wrong result. Mutants: unsure
// is an answer, a real failure beside it is none.
test("failures that all have words of a time limit are no answer, as text cannot tell them from a slow PC's; with one real failure beside them they are", () => {
  for (const why of ["AssertionError [ERR_ASSERTION]: ✔ one\n  ℹ fail 0\n  ℹ cancelled 0", '[TimeoutError: The operation was aborted due to timeout]', 'Error: timed out waiting for the board', LIMIT]) {
    const ran = (...cases) => answerOf({ ...RAN, status: 1, stdout: `${summary(cases.length)}${failing(...cases)}` })
    assert.deepEqual(ran(['a case', why]), { answer: false, ok: false, text: 'the summary says fail 1, but each failure has words of a time limit, so text cannot tell whether it is a slow PC', limit: false }, why)
    assert.deepEqual(core(ran(['a case', why], ['another', WRONG])), { answer: true, ok: false, text: 'the summary says fail 2', limit: false }, why)
  }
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
    ['a named one that its parent ended', of(['it waits', "'test did not finish before its parent and was cancelled'"])],
    ['a named one and one that its parent ended', of(['it waits', LIMIT], ['it waits too', "'test did not finish before its parent and was cancelled'"])],
    ['a named one whose own words say it', of(['it waits', "Error: the fake server timed out after 1000ms"])],
    // F132: a test that throws node's sentence is a failed test for the summary, and its sentence counts only as the one line right after the name.
    ['its sentence, thrown by the test', { ...RAN, status: 1, stdout: `${summary(1)}${failing(['it waits', LIMIT])}` }],
    ['its sentence further down, in a diff', of(['it waits', `AssertionError [ERR_ASSERTION]: no\n  ${LIMIT}`])],
    ['its sentence first, with more after it', of(['it waits', `${LIMIT}\n  at a line of the test`])],
    ['its sentence inside a line', of(['it waits', `Error: ${LIMIT}`])],
    ['its sentence in a name of two lines', of([`it waits (1ms)\n  ${LIMIT}\nmore`, WRONG])],
    ['its sentence deeper than node writes it', of(['it waits', `  ${LIMIT}`])],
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
  const coloured = of(['it waits', LIMIT]).stdout.replace(/^(.+)$/gm, '\x1b[31m$1\x1b[39m')
  assert.deepEqual(answerOf({ ...RAN, status: 1, stdout: coloured }, { limits }), { answer: true, ok: false, text: 'caught by a time limit: it waits', limit: true }, 'in colour')
  // With another test that really failed it is the tests' failure, whatever else timed out.
  const both = { ...RAN, status: 1, stdout: `${summary(1, 1)}${failing(['a case', WRONG], ['it waits', LIMIT])}` }
  assert.deepEqual(core(answerOf(both, { limits })), { answer: true, ok: false, text: 'the summary says fail 1', limit: false })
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
  const [waits, group, fails, green, throws, says] = await Promise.all([
    "test('it waits', { timeout: 300 }, wait)\ntest('it passes', () => {})",
    "test('a group', { timeout: 300 }, async (t) => { await t.test('it waits', wait) })",
    "test('it fails', () => { throw new Error('no') })\ntest('it waits', { timeout: 300 }, wait)",
    "test('it passes', () => {})",
    "test('it waits', () => { throw 'test timed out after 300ms' })",
    "test('it fails', () => { throw new Error('ℹ cancelled 0') })",
  ].map(run))
  assert.equal(answerOf(waits).answer, false, waits.stdout)
  assert.deepEqual(answerOf(waits, { limits: ['it waits'] }), { answer: true, ok: false, text: 'caught by a time limit: it waits', limit: true }, waits.stdout)
  assert.equal(answerOf(waits, { limits: ['it passes'] }).answer, false)
  assert.equal(answerOf(group, { limits: ['it waits'] }).answer, false, `the inner one was cancelled: ${group.stdout}`)
  assert.deepEqual(core(answerOf(fails, { limits: ['it waits'] })), { answer: true, ok: false, text: 'the summary says fail 1', limit: false }, fails.stdout)
  assert.deepEqual(answerOf(green, { limits: ['it waits'] }), { answer: true, ok: true, text: 'green', limit: false }, green.stdout)
  assert.deepEqual([answerOf(throws, { limits: ['it waits'] }), answerOf(says)].map(one => [one.answer, one.limit]), [[false, false], [false, false]], `${throws.stdout}${says.stdout}`)
})

describe('pieces.mjs', { concurrency: 8 }, () => {
  // The last one, with its real runs, takes longest: it goes first, so the others fill its time.
  for (const [name, run] of [cases.at(-1), ...cases.slice(0, -1)]) it(name, run)
})
