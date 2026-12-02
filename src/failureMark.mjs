// F132 (2026-12-01): what a failed case says of the code, for the reporter (tools/openFilesReporter.mjs) and so for the comparison with main
// (src/compareWithMain.mjs). Main may excuse only what surely is the very same failure. A list of words for what may be a slow PC never knows them all
// ("Not within 90 s: ..."; the core review), so chat 1 turned it round: what is not surely the same excuses nothing. DESIGN.md, F132, says what
// is left. Only the kind, the place and a hash go in the reporter's line, never a value: it may hold a path or a text that belongs in no record.
// An error comes from the test's own process as a copy, so it is only data. Anything else in it could run code, or go on without end,
// when it is read. So it is first looked at without running any of it, and one that is not only data, or that is big, is not read at all.
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { types } from 'node:util'
import { serialize } from 'node:v8'

import { failureKind } from './landing.mjs'

/** How much of an error is read: each value in it counts for 50 beside its characters, and a byte for 10. */
const MOST = 1_000_000
/** How many values may stand in each other. */
const DEEPEST = 100
const BIGGEST = 2n ** 256n
const ERRORS = [Error, TypeError, RangeError, URIError, SyntaxError, ReferenceError, EvalError]
const BYTES = [Buffer, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array]
/** What an object may be made by. */
const DATA = new Set([null, ...[Object, Array, Map, Set, Date, RegExp, ...ERRORS, ...BYTES].map(one => one.prototype)])
/** A size as node itself knows it, whatever an object says of itself. */
const sizeBy = (made, name) => Object.getOwnPropertyDescriptor(made, name).get
const [bytesOf, mapSize, setSize] = [sizeBy(Object.getPrototypeOf(Uint8Array.prototype), 'byteLength'), sizeBy(Map.prototype, 'size'), sizeBy(Set.prototype, 'size')]

/**
 * Every text in `value`, also the names of its keys, or null when it is not only data (it has a getter, proxy, function, symbol, class of its own, or a
 * real error, whose stack is made when it is read) or is too big. It runs nothing of it. (Not by inspect: that has cuts, calls what it finds, and
 * compares the lines of two stacks: about four times as long for twice as many lines.)
 */
function textsIn(value) {
  const [texts, todo, seen] = [[], [], new Set()]
  let left = MOST
  const add = (one, depth) => {
    left -= 50
    todo.push([one, depth])
  }
  const read = (text) => {
    left -= text.length
    texts.push(text)
  }
  add(value, 0)
  while (todo.length > 0 && left >= 0) {
    const [one, depth] = todo.pop()
    if (typeof one === 'string') read(one)
    else if (typeof one === 'bigint' ? one > BIGGEST || one < -BIGGEST : typeof one === 'function' || typeof one === 'symbol') return null
    else if (typeof one === 'object' && one !== null && !seen.has(one)) {
      seen.add(one)
      if (depth > DEEPEST || types.isProxy(one) || types.isNativeError(one) || !DATA.has(Object.getPrototypeOf(one))) return null
      // Its size first: to list what is in it takes as long as it is.
      const size = types.isTypedArray(one) ? bytesOf.call(one) / 5 : Array.isArray(one) ? one.length : types.isMap(one) ? mapSize.call(one) : types.isSet(one) ? setSize.call(one) : 0
      if (size * 50 > left) return null
      if (types.isTypedArray(one)) {
        left -= size * 50
        continue
      }
      for (const key of Reflect.ownKeys(one)) {
        const own = Reflect.getOwnPropertyDescriptor(one, key)
        if (!('value' in own) || left < 0) return null
        read(String(key))
        add(own.value, depth + 1)
      }
      if (types.isMap(one)) for (const [key, entry] of Map.prototype.entries.call(one)) [key, entry].forEach(each => add(each, depth + 1))
      if (types.isSet(one)) for (const entry of Set.prototype.values.call(one)) add(entry, depth + 1)
      if (types.isRegExp(one)) read(one.source)
    }
  }
  return left < 0 ? null : texts
}

/** A value that `one` has itself, read without running anything; undefined when it has none. */
const dataOf = (one, name) => (typeof one === 'object' && one !== null && !types.isProxy(one) ? Reflect.getOwnPropertyDescriptor(one, name)?.value : undefined)

const asPath = path => path.replace(/\\/g, '/').toLowerCase()
/**
 * A line of a stack as `{ file, at }` (its place in the file), `file` node's own name ("node:...") or a path; null when it has none (`<anonymous>`) or is
 * of a made function (`eval`). The place is the last `:line:col` of the line, so a path may hold "(" (`C (1)`), and it may be on a share.
 */
function frameOf(line) {
  if (line.includes('(eval at ')) return null
  const [, where, at] = /^ {4}at (?:async )?(?:.*? \()?((?:file:\/\/|node:|[A-Za-z]:\\|\\\\|\/).*):(\d+:\d+)\)?$/.exec(line) ?? []
  if (where === undefined) return null
  return { file: where.startsWith('file:') ? asPath(fileURLToPath(where)) : asPath(where), at }
}
/** More frames, or longer ones, are not read (node keeps 10). */
const [MOST_FRAMES, LONGEST] = [200, 1000]
/** The folders of a worktree that hold what the tests share: a change of them is never compared with main (src/compareWithMain.mjs neverCompared). */
const SHARED = /^(?:test|fixtures)\//
/**
 * Where an assertion failed: each frame of the test file `file` itself ("16:41"), and of every file in the worktree `root`'s test/ and fixtures/, by its
 * path from there ("test/kit.mjs:4:3"), from the first of them to the next frame of node's test runner: "test/kit.mjs:4:3 < 16:41". A helper's frames
 * tell its assertions apart (F132's second look: test/qaKit.mjs has three alike). Those files are the same on both sides, as a change of one is never
 * compared; the board's own code is left out, as it moves. null: not readable. The message is taken out first, as it may have lines that look like
 * frames. Without a frame of the test file before the runner's, or without the runner's frame, the stack was cut off (node keeps 10), or it is of a
 * timer, and then nobody knows who called.
 */
function placeOf({ message, stack }, file, root) {
  if (typeof message !== 'string' || typeof stack !== 'string' || typeof file !== 'string' || typeof root !== 'string' || !stack.includes(message)) return null
  const lines = stack.slice(stack.indexOf(message) + message.length).split('\n').filter(line => line.startsWith('    at '))
  if (lines.length > MOST_FRAMES || lines.some(line => line.length > LONGEST)) return null
  const own = asPath(file)
  const base = `${asPath(root).replace(/\/+$/, '')}/`
  const kept = (one) => {
    if (one === null) return null
    if (one.file === own) return one.at
    const path = one.file.startsWith(base) ? one.file.slice(base.length) : null
    return path !== null && SHARED.test(path) ? `${path}:${one.at}` : null
  }
  const frames = lines.map(frameOf)
  const first = frames.findIndex(one => kept(one) !== null)
  const end = frames.findIndex((one, at) => at > first && one?.file.startsWith('node:internal/test_runner/'))
  if (first < 0 || end < 0 || !frames.slice(first, end).some(one => one?.file === own)) return null
  const place = frames.slice(first, end).map(kept).filter(one => one !== null)
  // " < " parts the frames, so no path in it may hold "<".
  return place.some(one => /[<\n]/.test(one)) ? null : place.join(' < ')
}

/**
 * What node's failure of a case says of the code (the data of its `test:fail`):
 * - `{ late: true }`: nothing, by node's own type of it (failureKind, the one rule for that);
 * - `{ place, same }`: it is sure. It is an assertion of that case without words of a time limit, `place` is where it failed (placeOf, in the worktree
 *   `root`: the reporter's own folder), and `same` is
 *   a hash of its whole message, its operator and both values. Not only of its message: node cuts that. Two failures of a case with the same
 *   place and hash are the same failure;
 * - `{ unsure }`: nobody can tell, and this says why: `skipped` (it skipped itself before it failed), `limit` (words of a time limit), `other` (no assertion
 *   of the case: another error, or a hook; also one that node passed on without its code, as a value has a function in it), `unreadable` (an
 *   assertion that is big, deep or not only data), `place` (not readable) or `values` (node did not pass one on: it is a function or a symbol).
 *   Any doubt is unsure.
 * It never throws, and never has a value of the error. PURE.
 */
export function failureMark({ file, skip, details } = {}, root = process.cwd()) {
  const { failureType, cause } = details?.error ?? {}
  if (failureKind({ failureType }) === 'late') return { late: true }
  try {
    if (skip !== undefined) return { unsure: 'skipped' }
    const texts = textsIn(cause)
    if (texts !== null && texts.some(text => failureKind({ text }) !== 'real')) return { unsure: 'limit' }
    if (failureType !== 'testCodeFailure' || dataOf(cause, 'code') !== 'ERR_ASSERTION' || dataOf(cause, 'name') !== 'AssertionError') return { unsure: 'other' }
    // From here on it is only data, so its values can be read as usual.
    if (texts === null) return { unsure: 'unreadable' }
    const place = placeOf(cause, file, root)
    if (place === null) return { unsure: 'place' }
    const values = ['message', 'operator', 'actual', 'expected']
    if (!values.every(name => Object.hasOwn(cause, name))) return { unsure: 'values' }
    return { place, same: createHash('sha256').update(serialize(values.map(name => cause[name]))).digest('hex') }
  } catch {
    return { unsure: 'unreadable' }
  }
}
