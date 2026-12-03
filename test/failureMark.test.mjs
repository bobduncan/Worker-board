// F132: what a failed case says of the code, for the comparison with main (src/failureMark.mjs): late, unsure (and why), or sure, with its place
// and a hash of its message and values. These are made-up failures; test/testEvents.test.mjs has node's own, on both sides.
import assert from 'node:assert/strict'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { deserialize, serialize } from 'node:v8'

import { failureMark } from '../src/failureMark.mjs'

/** The worktree the run is in (the reporter's own folder), and the test file in it. */
const [ROOT, FILE] = ['C:\\gate one', 'C:\\gate one\\test\\x.test.mjs']
const at = (place, file = FILE, how = 'TestContext.<anonymous> ') => `    at ${how}(${file.startsWith('node:') || file.startsWith('file:') ? file : file.endsWith('.cjs') ? file : pathToFileURL(file).href}:${place})`
const RUNNER = at('1382:25', 'node:internal/test_runner/test', 'Test.run ')
/** A failed assertion as node's reporters get it from the test's own process: only data. `frames` are its stack's lines after the message. */
const failed = ({ message = '1 !== 2', frames = [at('10:5'), RUNNER], ...over } = {}) => Object.create(Error.prototype, Object.getOwnPropertyDescriptors({
  name: 'AssertionError', message, stack: `AssertionError [ERR_ASSERTION]: ${message}\n${frames.join('\n')}`, code: 'ERR_ASSERTION', actual: 1, expected: 2, operator: 'strictEqual', ...over,
}))
const mark = (cause, over = {}, root = ROOT) => failureMark({ file: FILE, details: { error: { failureType: 'testCodeFailure', cause } }, ...over }, root)
const without = (one, name) => {
  const { [name]: _left, ...rest } = Object.getOwnPropertyDescriptors(one)
  return Object.create(Error.prototype, rest)
}

// Mutants: each condition left out or turned, the order of a reason, late by anything else than node's type.
test('each condition of a sure failure: an assertion by its type, code and name, no words of a time limit, not skipped; else it is unsure, and says why; late is only node\'s own type', () => {
  assert.deepEqual(Object.keys(mark(failed())), ['place', 'same'])
  for (const [what, cause, over, why] of [
    ['another type', failed(), { details: { error: { failureType: 'hookFailed', cause: failed() } } }, 'other'],
    ['no type', failed(), { details: { error: { cause: failed() } } }, 'other'],
    ['another code', failed({ code: 'ERR_OTHER' }), {}, 'other'], ['no code', without(failed(), 'code'), {}, 'other'],
    ['another name', failed({ name: 'Error' }), {}, 'other'], ['no name of its own', without(failed(), 'name'), {}, 'other'],
    ['a text', 'no', {}, 'other'], ['nothing', null, {}, 'other'], ['nothing at all', undefined, {}, 'other'], ['a number', 7, {}, 'other'],
    ['another error that cannot be read', new Error('real'), {}, 'other'], ['a text too long to read', 'x'.repeat(2_000_000), {}, 'other'],
    ['words of a time limit in its message', failed({ message: 'the page timed out' }), {}, 'limit'],
    ['words of a time limit in a value', failed({ actual: 'it was cancelled' }), {}, 'limit'],
    ['words of a time limit in its cause', failed({ cause: { message: 'a TimeoutError' } }), {}, 'limit'],
    ['words of a time limit as a name', failed({ actual: { cancelled: 1 } }), {}, 'limit'], ['as the name of a symbol', failed({ actual: { [Symbol('timed out')]: 1 } }), {}, 'limit'],
    ['in a map', failed({ actual: new Map([['a', 'timed out']]) }), {}, 'limit'], ['as a key in a map', failed({ actual: new Map([['timed out', 1]]) }), {}, 'limit'],
    ['in a set', failed({ actual: new Set(['timed out']) }), {}, 'limit'], ['in the pattern it looked for', failed({ expected: /timed out/ }), {}, 'limit'],
    ['skipped, with a reason', failed(), { skip: 'not here' }, 'skipped'], ['skipped', failed(), { skip: true }, 'skipped'], ['skipped, in a way of its own', failed(), { skip: '' }, 'skipped'],
    ['no error', undefined, { details: {} }, 'other'], ['no details', undefined, { details: undefined }, 'other'],
  ]) assert.deepEqual(mark(cause, over), { unsure: why }, what)
  for (const failureType of ['testTimeoutFailure', 'cancelledByParent']) {
    assert.deepEqual(mark(failed(), { details: { error: { failureType, cause: failed() } } }), { late: true }, failureType)
    assert.deepEqual(mark(failed(), { skip: true, details: { error: { failureType } } }), { late: true }, `${failureType}, also when skipped, as before`)
  }
  assert.deepEqual(failureMark(), { unsure: 'other' })
})

// Mutants: only the first frame of the test file, all of them past the runner's, no runner's frame needed, one before them enough, frames of other
// files in the place, frames read out of the message, the message not looked for, a frame that eval made, another spelling of the file.
test('its place is every frame of the test file itself and of the files in the worktree\'s test/ and fixtures/, from the first one to the next frame of node\'s runner, with the message taken out of the stack; without a frame of the test file before such a runner\'s frame, or without the message in the stack, it is unsure', () => {
  const placeOf = over => mark(failed(over))
  // A helper of the tests, which the change cannot have changed (then nothing is compared), and code of the board, which it may have.
  const other = at('3:3', 'C:\\gate one\\test\\kit.mjs', 'helper ')
  const fixture = at('8:1', 'C:\\gate one\\fixtures\\land\\gate.mjs', 'gate ')
  const code = at('5:9', 'C:\\gate one\\src\\code.mjs', 'code ')
  const near = at('5:9', 'C:\\gate one\\tests\\kit.mjs', 'near ')
  const outside = at('5:9', 'C:\\elsewhere\\test\\kit.mjs', 'outside ')
  const node = at('227:14', 'node:async_hooks', 'Test.runInAsyncScope ')
  for (const [what, frames, place] of [
    ['one frame', [at('10:5'), node, RUNNER], '10:5'],
    ['a helper in another file, then node itself', [other, at('10:5'), node, RUNNER], 'test/kit.mjs:3:3 < 10:5'],
    ['another assertion of that helper', [at('4:3', 'C:\\gate one\\test\\kit.mjs', 'helper '), at('10:5'), node, RUNNER], 'test/kit.mjs:4:3 < 10:5'],
    ['a fixture, in capitals', [fixture.replace('gate.mjs', 'GATE.mjs'), at('10:5'), RUNNER], 'fixtures/land/gate.mjs:8:1 < 10:5'],
    ['the board\'s code, a folder like test, and one outside the worktree, are left out', [code, near, outside, at('10:5'), code, RUNNER], '10:5'],
    ['the board\'s code before a helper', [code, other, at('10:5'), RUNNER], 'test/kit.mjs:3:3 < 10:5'],
    ['a helper in the test file, called from it', [at('7:31', FILE, 'check '), at('16:41'), RUNNER], '7:31 < 16:41'],
    ['the same with another file in between', [at('7:31', FILE, 'check '), other, at('16:41'), RUNNER], '7:31 < test/kit.mjs:3:3 < 16:41'],
    ['after the runner, as for a subtest', [at('7:31'), RUNNER, at('5:5'), RUNNER], '7:31'],
    ["the runner's own assertion first (t.assert)", [RUNNER, at('10:5'), node, RUNNER], '10:5'],
    ['after an await', [at('10:5', FILE, 'async TestContext.<anonymous> '), at('9:9', 'node:internal/test_runner/test', 'async Test.run ')], '10:5'],
    ['without a function', [`    at ${pathToFileURL(FILE).href}:10:5`, RUNNER], '10:5'],
    ['without a function, after an await', [`    at async ${pathToFileURL(FILE).href}:10:5`, RUNNER], '10:5'],
    ['in capitals, and with a query', [`    at x (${pathToFileURL(FILE).href.toUpperCase().replace('FILE:', 'file:')}?v=1:10:5)`, RUNNER], '10:5'],
    ['a made function in between', [at('7:31'), `    at eval (eval at <anonymous> (${pathToFileURL(FILE).href}:5:3), <anonymous>:1:1)`, RUNNER], '7:31'],
    ['a made function of a helper in between', [at('7:31'), `    at eval (eval at <anonymous> (${pathToFileURL('C:\\gate one\\test\\kit.mjs').href}:5:3), <anonymous>:1:1)`, RUNNER], '7:31'],
  ]) assert.equal(placeOf({ frames }).place, place, what)
  // A worktree in a folder with '(' in its name, and one on a share: the same place, ESM and CommonJS.
  for (const root of ['C:\\gate (1)', 'C:\\a (b) c\\gate (1)', '\\\\server\\share (2)\\gate']) {
    const [file, cjs, kit] = ['test\\x.test.mjs', 'test\\y.cjs', 'test\\kit.mjs'].map(one => `${root}\\${one}`)
    const of = (frames, own = file) => failureMark({ file: own, details: { error: { failureType: 'testCodeFailure', cause: failed({ frames: [...frames, RUNNER] }) } } }, `${root}\\`).place
    assert.equal(of([at('4:3', kit, 'helper '), at('10:5', file)]), 'test/kit.mjs:4:3 < 10:5', root)
    assert.equal(of([`    at helper (${kit}:4:3)`, `    at Object.<anonymous> (${cjs}:10:5)`], cjs), 'test/kit.mjs:4:3 < 10:5', `${root}, CommonJS`)
  }
  assert.equal(mark(failed({ frames: ['    at Object.<anonymous> (C:\\gate one\\test\\y.cjs:4:2)', RUNNER] }), { file: 'C:\\gate one\\test\\y.cjs' }).place, '4:2', 'CommonJS, by its path')
  for (const [what, over] of [
    ['no frame of the test file', { frames: [other, RUNNER] }], ['no frame of the test file before the runner', { frames: [other, RUNNER, at('10:5'), RUNNER] }], ['no frame at all', { frames: [] }],
    ['a helper whose name cannot stand in a place', { frames: [at('4:3', 'C:\\gate one\\test\\a < b.mjs', 'helper '), at('10:5'), RUNNER] }],
    ['no runner after it, as in a timer', { frames: [at('10:5'), at('635:17', 'node:internal/timers', 'listOnTimeout ')] }],
    ['the runner only before it', { frames: [RUNNER, at('10:5')] }],
    ['cut off at ten frames', { frames: Array.from({ length: 10 }, () => at('9:64', FILE, 'down ')) }],
    ['the runner only by name', { frames: [at('10:5'), at('1:1', 'C:\\gate one\\node-internal\\test_runner\\test.mjs')] }],
    ['more frames than are read', { frames: [at('10:5'), ...Array(250).fill(node), RUNNER] }],
    ['a frame that is too long to read', { frames: [at('7:31'), `    at ${'x'.repeat(5000)} (${pathToFileURL(FILE).href}:5:3)`, RUNNER] }],
    ['another stack than its message', { stack: `AssertionError [ERR_ASSERTION]: other words\n${at('10:5')}\n${RUNNER}` }],
    ['no stack', { stack: undefined }], ['a stack that is no text', { stack: 7 }],
    ['only a frame inside its message', { message: `it said:\n${at('1:1')}\n${RUNNER}\nthe end`, frames: [other, RUNNER] }],
  ]) assert.deepEqual(placeOf(over), { unsure: 'place' }, what)
  assert.deepEqual(mark(failed({ message: 7, stack: `7\n${at('10:5')}\n${RUNNER}` })), { unsure: 'place' }, 'a message that is no text')
  // What looks like a frame in the message is none.
  assert.equal(placeOf({ message: `it said:\n${at('1:1')}\n${RUNNER}\nthe end` }).place, '10:5')
  assert.deepEqual(mark(failed(), { file: undefined }), { unsure: 'place' })
  assert.deepEqual(mark(failed(), {}, 7), { unsure: 'place' }, 'no folder of the worktree')
  assert.equal(mark(failed({ frames: [other, at('10:5'), RUNNER] }), {}, 'C:\\gate one\\').place, 'test/kit.mjs:3:3 < 10:5', 'the folder with its own slash')
  // An error of its own while it is read: never out of it.
  assert.deepEqual(placeOf({ frames: [at('10:5'), '    at x (file:///C:/a%2Fb.mjs:1:1)', RUNNER] }), { unsure: 'unreadable' })
})

// Mutants: the message, operator, actual or expected left out of the hash, a key that is missing counted as undefined, the stack or another key in it.
test('its hash is of the whole message, operator and both values, as node passed them on, and of nothing else; a key that node left out makes it unsure', () => {
  const same = over => mark(failed(over)).same
  const long = 'log line '.repeat(1500)
  assert.match(same({}), /^[0-9a-f]{64}$/)
  assert.equal(same({}), same({ frames: [at('99:1'), RUNNER], diff: 'full', generatedMessage: false }))
  for (const [what, one, two] of [
    ['the message', {}, { message: '1 !== 2 ' }], ['the operator', {}, { operator: 'deepStrictEqual' }], ['the actual value', {}, { actual: 3 }], ['the expected value', {}, { expected: 3 }],
    ['undefined and null', { actual: undefined }, { actual: null }], ['a number and its text', {}, { actual: '1' }], ['0 and -0', { actual: 0 }, { actual: -0 }],
    ['the end of a long text', { actual: `${long}one` }, { actual: `${long}two` }], ['the end of a long list', { actual: [...Array(400).keys(), 1] }, { actual: [...Array(400).keys(), 2] }],
    ['deep inside', { actual: { a: { b: { c: { d: { e: 1 } } } } } }, { actual: { a: { b: { c: { d: { e: 2 } } } } } }],
    ['a map', { actual: new Map([['a', 1]]) }, { actual: new Map([['a', 2]]) }], ['a set', { actual: new Set([1]) }, { actual: new Set([2]) }],
    ['bytes', { actual: Buffer.concat([Buffer.alloc(100), Buffer.from('a')]) }, { actual: Buffer.concat([Buffer.alloc(100), Buffer.from('b')]) }],
    ['a pattern', { expected: /a/ }, { expected: /a/i }], ['a date', { actual: new Date(1) }, { actual: new Date(2) }], ['a big number', { actual: 10n }, { actual: 11n }],
  ]) assert.notEqual(same(one), same(two), what)
  for (const value of [undefined, null, '', 0, -0, NaN, true, 10n, [], {}, [, 1], new Map(), new Set([[]]), /a/g, new Date(NaN), Buffer.from('x'), new Float64Array(2), Object.create(null)]) {
    // Each side has a copy of its own process's value. (The value itself may be kept in another form than its copy: an empty list is.)
    const copy = () => deserialize(serialize(value))
    assert.match(same({ actual: copy() }) ?? 'none', /^[0-9a-f]{64}$/, `sure: ${typeof value} ${String(Object.prototype.toString.call(value))}`)
    assert.equal(same({ actual: copy() }), same({ actual: copy() }), `the same: ${typeof value} ${String(Object.prototype.toString.call(value))}`)
  }
  const circle = () => {
    const one = { a: 1 }
    one.self = one
    return one
  }
  assert.match(same({ actual: circle() }) ?? 'none', /^[0-9a-f]{64}$/)
  assert.equal(same({ actual: circle() }), same({ actual: circle() }))
  for (const name of ['operator', 'actual', 'expected']) assert.deepEqual(mark(without(failed(), name)), { unsure: 'values' }, name)
  assert.equal(mark(failed({ actual: undefined })).unsure, undefined, 'a value that is there and is undefined')
})

// Chat 1: nothing in the error may stop or hang the reporter, and no value goes in its line. Mutants: each limit or check left out (a deep value then
// throws in v8 and is cut without a word by inspect), a getter read, a value's own inspect called.
test('nothing in an error is run, and one that is too big, too deep or made by anything else than data is unsure, at once; its line never has a value in it', () => {
  let ran = 0
  const run = () => {
    ran += 1
    for (;;) if (Date.now() > 0) return 'run'
  }
  const deep = (levels) => {
    let one = {}
    for (let level = 0; level < levels; level += 1) one = { one }
    return one
  }
  class Own {}
  const trap = new Proxy({}, { get: run, ownKeys: run, getOwnPropertyDescriptor: run, getPrototypeOf: run, has: run })
  for (const [what, value] of [
    ['a getter', { get a() { return run() } }], ['a getter in a list', [Object.defineProperty({}, 'x', { get: run })]], ['a hidden getter', Object.defineProperty({}, 'x', { get: run, enumerable: false })],
    ['a getter by a symbol', { get [Symbol('x')]() { return run() } }], ['a proxy', trap], ['a proxy in a map', new Map([['a', trap]])], ['a proxy as a key', new Map([[trap, 1]])], ['a proxy in a set', new Set([trap])],
    ['a proxy as a prototype', Object.create(trap)], ['a function', run], ['a function inside', { a: { run } }], ['a symbol', Symbol('x')], ['an own class', new Own()],
    ['its own inspect', { [Symbol.for('nodejs.util.inspect.custom')]: run }], ['its own toString', { toString: run }], ['a promise', Promise.resolve(1)], ['a real error', new Error('real')], ['a real error whose stack is only data', Object.defineProperty(new Error('real'), 'stack', { value: 'Error: real' })], ['a boxed text', Object('text')],
    ['a long text', 'x'.repeat(2_000_000)], ['many texts', Array.from({ length: 9000 }, (_, n) => `${n}`.padEnd(100))], ['a long name', { ['x'.repeat(2_000_000)]: 1 }],
    ['a long name by a symbol', { [Symbol('x'.repeat(2_000_000))]: 1 }], ['a long list', Array.from({ length: 100_000 }, () => 0)], ['a long empty list', new Array(4_000_000_000)], ['many keys', Object.fromEntries(Array.from({ length: 50_000 }, (_, n) => [n, n]))],
    ['a big map', new Map(Array.from({ length: 50_000 }, (_, n) => [n, n]))], ['a big set', new Set(Array(50_000).keys())], ['many bytes', new Uint8Array(1_000_000)], ['many lists of bytes', Array.from({ length: 4 }, () => new Uint8Array(40_000))], ['a long pattern', new RegExp('x'.repeat(1_100_000))],
    ['a huge number', 1n << 1_000_000n], ['a huge number below 0', -(1n << 1_000_000n)], ['101 deep', deep(101)], ['30,000 deep', deep(30_000)], ['deep in lists', JSON.parse(`${'['.repeat(5000)}${']'.repeat(5000)}`)],
  ]) {
    for (const [where, cause] of [['as the actual value', failed({ actual: value })], ['as its cause', failed({ cause: value })], ['as the error itself', value]]) {
      const began = performance.now()
      const found = mark(cause)
      assert.deepEqual(found, { unsure: where === 'as the error itself' ? 'other' : 'unreadable' }, `${what}, ${where}`)
      assert.ok(performance.now() - began < 2000, `${what}, ${where}`)
    }
  }
  for (const name of ['message', 'stack', 'actual', 'operator']) assert.deepEqual(mark(Object.defineProperty(failed(), name, { get: run })), { unsure: 'unreadable' }, `a getter as its ${name}`)
  // Nothing says that these are assertions.
  for (const name of ['code', 'name']) assert.deepEqual(mark(Object.defineProperty(failed(), name, { get: run })), { unsure: 'other' }, `a getter as its ${name}`)
  assert.deepEqual(mark(new Proxy(failed(), { get: run, getOwnPropertyDescriptor: run })), { unsure: 'other' })
  assert.equal(ran, 0, 'nothing of it was run')
  // Just within the limits: read whole.
  for (const value of ['x'.repeat(900_000), deep(90), Array(5000).fill(0), new Uint8Array(50_000), 1n << 200n]) assert.deepEqual(Object.keys(mark(failed({ actual: value }))), ['place', 'same'])
  assert.deepEqual(mark(failed({ actual: `${'x'.repeat(900_000)} timed out` })), { unsure: 'limit' }, 'the words at the end of a long text')
  assert.deepEqual(mark(failed({ actual: [...Array(3000).fill(0), 'it timed out'] })), { unsure: 'limit' }, 'in a long list')
  assert.deepEqual(mark(failed({ cause: { cause: { cause: { cause: { cause: { message: 'it timed out' } } } } } })), { unsure: 'limit' }, 'deep inside')
  const secret = JSON.stringify(mark(failed({ message: 'my secret', actual: 'C:\\my secret', expected: { secret: true } })))
  assert.deepEqual([Object.keys(JSON.parse(secret)), secret.includes('secret')], [['place', 'same'], false])
})
