// F129 (2026-12-05, chat 1: "B decided"): a go-live's main run starts its longest test files first, by the times of the newest landed
// go-live; files without a time go first; anything it cannot read gives today's order and says why (src/testOrder.mjs).
import assert from 'node:assert/strict'
import test from 'node:test'

import { gateOrder, logTimes, longestFirst, mainCheckout, newestTimes, orderHere, switchOf } from '../src/testOrder.mjs'

const list = (rows) => [`test files by time (seconds), ${rows.length} files:`, ...rows.map(([seconds, file]) => `${seconds.toFixed(1).padStart(7)}  ${file}`)]
const landing = (fields) => JSON.stringify({ at: '2026-12-05T14:15:57.263Z', result: 'landed', ...fields })

test('the times of a gate log: its longest list is the main run, whatever comes before or after it', () => {
  const text = [
    'guard set: 2 files', ...list([[3, 'test/a.test.mjs'], [1, 'test/b.test.mjs']]),
    'main run', ...list([[50, 'test/big.test.mjs'], [7.5, 'test/a.test.mjs'], [0.2, 'test/b.test.mjs']]),
    '===== rerun alone: test\\big.test.mjs =====', ...list([[48.6, 'test/big.test.mjs']]),
  ].join('\r\n')
  const { times, why } = logTimes(text)
  assert.equal(why, undefined)
  assert.deepEqual([...times], [['test/big.test.mjs', 50], ['test/a.test.mjs', 7.5], ['test/b.test.mjs', 0.2]])
})

test('a gate log without a list has no times; a torn list or a wrong number says so', () => {
  assert.equal(logTimes('go-live check: 3 of 3 test files\nnothing more').why, 'its log has no list of file times')
  const torn = [...list([[2, 'test/a.test.mjs'], [1, 'test/b.test.mjs']])]
  torn[2] = '  1.0 test/b.test.mjs'
  assert.equal(logTimes(torn.join('\n')).why, 'its list of file times is torn at line 2 of 2')
  const short = list([[2, 'test/a.test.mjs'], [1, 'test/b.test.mjs']]).slice(0, 2)
  assert.equal(logTimes(short.join('\n')).why, 'its list of file times is torn at line 2 of 2')
  const twice = list([[2, 'test/a.test.mjs'], [1, 'test/a.test.mjs']])
  assert.equal(logTimes(twice.join('\n')).why, 'its list of file times names test/a.test.mjs twice')
})

test('the newest landed go-live with a list: a refused one, one without a log, one whose log is gone or has no list is passed over', () => {
  const logs = new Map([
    ['old.log', list([[9, 'test/old.test.mjs']]).join('\n')],
    ['good.log', list([[5, 'test/a.test.mjs'], [2, 'test/b.test.mjs']]).join('\n')],
    ['empty.log', 'the gate was stopped'],
    ['refused.log', list([[1, 'test/x.test.mjs']]).join('\n')],
  ])
  const landings = [
    landing({ gateLog: 'old.log' }), landing({ gateLog: 'good.log' }), 'not json', landing({ gateLog: 'empty.log' }),
    landing({ gateLog: 'gone.log' }), landing({ result: 'refused', gateLog: 'refused.log' }), landing({}), '',
  ].join('\n')
  const found = newestTimes(landings, (file) => logs.get(file) ?? null)
  assert.equal(found.log, 'good.log')
  assert.deepEqual([...found.times], [['test/a.test.mjs', 5], ['test/b.test.mjs', 2]])
  assert.equal(newestTimes('', () => null).why, 'no landed go-live has a log with file times')
  assert.equal(newestTimes(landing({ gateLog: 'empty.log' }), (file) => logs.get(file) ?? null).why, 'no landed go-live has a log with file times')
})

test('the newest landed log with a torn list gives today\'s order: it is never passed over for an older one', () => {
  const torn = list([[2, 'test/a.test.mjs'], [1, 'test/b.test.mjs']]).slice(0, 2).join('\n')
  const logs = new Map([['old.log', list([[9, 'test/a.test.mjs']]).join('\n')], ['torn.log', torn]])
  const found = newestTimes([landing({ gateLog: 'old.log' }), landing({ gateLog: 'torn.log' })].join('\n'), (file) => logs.get(file) ?? null)
  assert.equal(found.why, 'torn.log: its list of file times is torn at line 2 of 2')
})

test('the longest first: files without a time first, in today\'s order; equal times keep today\'s order; every file once', () => {
  const today = ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs', 'test/new1.test.mjs', 'test/d.test.mjs', 'test/new2.test.mjs']
  const times = new Map([['test/a.test.mjs', 1], ['test/b.test.mjs', 30], ['test/c.test.mjs', 5], ['test/d.test.mjs', 5], ['test/gone.test.mjs', 99]])
  assert.deepEqual(longestFirst(today, times), ['test/new1.test.mjs', 'test/new2.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs', 'test/d.test.mjs', 'test/a.test.mjs'])
  // A path with Windows' separators and another case is the same file.
  assert.deepEqual(longestFirst(['test\\A.test.mjs', 'test/b.test.mjs'], times), ['test/b.test.mjs', 'test\\A.test.mjs'])
})

test('the gate\'s order, with the line that says which: by the newest times, or today\'s with why', () => {
  const files = ['test/a.test.mjs', 'test/b.test.mjs', 'test/new.test.mjs']
  const landings = landing({ gateLog: 'C:\\data\\landings\\x.log' })
  const readLog = () => list([[1, 'test/a.test.mjs'], [20, 'test/b.test.mjs']]).join('\n')
  assert.deepEqual(gateOrder({ files, landings, readLog }), {
    files: ['test/new.test.mjs', 'test/b.test.mjs', 'test/a.test.mjs'], ordered: true, times: new Map([['test/a.test.mjs', 1], ['test/b.test.mjs', 20]]),
    lines: ['go-live check: the longest files first, by the times of C:\\data\\landings\\x.log (1 file without one goes first)'],
  })
  const none = gateOrder({ files, landings: '', readLog })
  assert.deepEqual(none, { files, ordered: false, lines: ['go-live check: today\'s order (no landed go-live has a log with file times)'] })
  const unread = gateOrder({ files, landings: null, readLog })
  assert.deepEqual(unread.lines, ['go-live check: today\'s order (data/landings.jsonl could not be read)'])
  assert.equal(gateOrder({ files, landings, readLog: () => { throw new Error('EBUSY') } }).lines[0], 'go-live check: today\'s order (the times could not be read: EBUSY)')
  const all = gateOrder({ files: ['test/b.test.mjs', 'test/a.test.mjs'], landings, readLog })
  assert.deepEqual(all.lines, ['go-live check: the longest files first, by the times of C:\\data\\landings\\x.log'])
  const three = gateOrder({ files: ['test/n1.test.mjs', 'test/n2.test.mjs', 'test/n3.test.mjs', 'test/a.test.mjs'], landings, readLog })
  assert.match(three.lines[0], /\(3 files without one go first\)$/)
})

// Chat 1 (a): a file of those times that is no test file any more is skipped and named. Mutants: gone files not named; files left out of this run
// (landScriptFull, still there) named as gone; a path in another spelling named as gone.
test('a file of the newest times that is gone (deleted or renamed) is skipped and named; one this run only leaves out is not', () => {
  const landings = landing({ gateLog: 'x.log' })
  const times = [[50, 'test/landScriptFull.test.mjs'], [20, 'test/b.test.mjs'], [9, 'test/old.test.mjs'], [1, 'test/A.test.mjs'], [3, 'test/older.test.mjs']]
  const readLog = () => list(times).join('\n')
  const files = ['test\\a.test.mjs', 'test/b.test.mjs']
  const all = [...files, 'test/landScriptFull.test.mjs']
  assert.deepEqual(gateOrder({ files, all, landings, readLog }), {
    files: ['test/b.test.mjs', 'test\\a.test.mjs'], ordered: true, times: new Map(times.map(([seconds, file]) => [file, seconds])),
    lines: ['go-live check: the longest files first, by the times of x.log', 'go-live check: 2 files of those times are gone, skipped: test/old.test.mjs, test/older.test.mjs'],
  })
  const one = gateOrder({ files, all, landings, readLog: () => list(times.slice(0, 3)).join('\n') })
  assert.deepEqual(one.lines.slice(1), ['go-live check: 1 file of those times is gone, skipped: test/old.test.mjs'])
  assert.deepEqual(gateOrder({ files, all, landings, readLog: () => list(times.slice(0, 2)).join('\n') }).lines.length, 1)
})

test('an order that is not the very same files, each once, is never run: today\'s order, and the line says so', () => {
  const files = ['test/a.test.mjs', 'test/b.test.mjs']
  const landings = landing({ gateLog: 'x.log' })
  const readLog = () => list([[1, 'test/a.test.mjs'], [20, 'test/b.test.mjs']]).join('\n')
  // A file lost, one twice (longer, and as long), and a stranger in a file's place (as long, each once: the mutants found it untested).
  for (const wrong of [(given) => given.slice(1), (given) => [...given, given[0]], (given) => [given[0], given[0]], (given) => [given[0], 'test/stranger.test.mjs']]) {
    assert.deepEqual(gateOrder({ files, landings, readLog, orderOf: wrong }), {
      files, ordered: false, lines: ['go-live check: today\'s order (the new order was not the same files, each once)'],
    })
  }
})

// Mutants: the folder of .git itself, not the one above it; a failed git taken for a folder; an empty answer taken for one.
test('the main checkout is the folder above git\'s common folder, also from a worktree; none when git cannot tell', () => {
  const asked = []
  const git = (answer) => (args) => {
    asked.push(args.join(' '))
    return answer
  }
  assert.equal(mainCheckout(git('C:/Projects/board/.git\n')), 'C:/Projects/board')
  assert.deepEqual(asked, ['rev-parse --path-format=absolute --git-common-dir'])
  assert.equal(mainCheckout(git(null)), null)
  assert.equal(mainCheckout(git('\n')), null)
})

// Chat 1 (3, its second answer): on without the key; false, a config.json that cannot be read and a value that is no true or false give
// today's order. Mutants: a switch read as on when config.json cannot be read or is not JSON; no key read as off; "false" (a word) read as off or on.
test('the switch in the main checkout\'s config.json: on unless "longestFirst" is false; off with why when it cannot be read or is no true or false', () => {
  assert.deepEqual(switchOf('{ "name": "Lava Tactics" }'), { on: true })
  assert.deepEqual(switchOf('{ "longestFirst": true }'), { on: true })
  // The core review (2026-12-05): a config.json saved with a byte-order mark (PowerShell 5.1, some editors) is read as the board reads it.
  assert.deepEqual(switchOf('\uFEFF{}'), { on: true })
  assert.deepEqual(switchOf('\uFEFF{ "longestFirst": false }'), { on: false, why: 'switched off in config.json ("longestFirst": false)' })
  assert.deepEqual(switchOf('{ "longestFirst": false }'), { on: false, why: 'switched off in config.json ("longestFirst": false)' })
  assert.deepEqual(switchOf(null), { on: false, why: 'config.json could not be read' })
  assert.deepEqual(switchOf('{ "longestFirst": '), { on: false, why: 'config.json is not JSON' })
  assert.deepEqual(switchOf('[]'), { on: false, why: 'config.json is not JSON' })
  for (const odd of ['"false"', '0', 'null']) assert.deepEqual(switchOf(`{ "longestFirst": ${odd} }`), { on: false, why: '"longestFirst" in config.json is neither true nor false' })
})

// Mutants: the times or the switch read in the worktree, not the main checkout; a switch that is off still ordering; git's failure ordering.
test('the go-live\'s order, read where the main checkout keeps its data: the switch, then its landings and logs', () => {
  const main = 'C:/b'
  const files = ['test/a.test.mjs', 'test/big.test.mjs']
  const log = 'C:\\b\\data\\landings\\1.log'
  const disk = (config) => ({
    [`${main}/config.json`]: config, [`${main}/data/landings.jsonl`]: landing({ gateLog: log }),
    [log]: list([[50, 'test/big.test.mjs'], [1, 'test/a.test.mjs']]).join('\n'),
  })
  const read = (files) => (file) => files[file.replace(/\\/g, '/')] ?? files[file] ?? null
  const git = () => `${main}/.git\n`
  const on = orderHere({ files, git, read: read(disk('{ "longestFirst": true }')) })
  assert.deepEqual(on, { files: ['test/big.test.mjs', 'test/a.test.mjs'], ordered: true, times: new Map([['test/big.test.mjs', 50], ['test/a.test.mjs', 1]]), lines: [`go-live check: the longest files first, by the times of ${log}`] })
  assert.deepEqual(orderHere({ files, git, read: read(disk('{ "longestFirst": false }')) }), { files, ordered: false, lines: ['go-live check: today\'s order (switched off in config.json ("longestFirst": false))'] })
  assert.deepEqual(orderHere({ files, git, read: read({}) }), { files, ordered: false, lines: ['go-live check: today\'s order (config.json could not be read)'] })
  assert.deepEqual(orderHere({ files, git: () => null, read: read(disk('{ "longestFirst": true }')) }), { files, ordered: false, lines: ['go-live check: today\'s order (git could not tell where the main checkout is)'] })
  const { [`${main}/data/landings.jsonl`]: _gone, ...noLandings } = disk('{ "longestFirst": true }')
  assert.deepEqual(orderHere({ files, git, read: read(noLandings) }).lines, ['go-live check: today\'s order (data/landings.jsonl could not be read)'])
})
