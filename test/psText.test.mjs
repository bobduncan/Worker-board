// B1712: the one rule for every PowerShell whose text the board reads (src/psText.mjs), the readers that accept a byte-order mark, and
// the reason a list that cannot be read keeps at each user, never holding a piece of the listing. No process is started here;
// test/psTextWindows.test.mjs runs the real cases.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { parseListing, parseMasks, parseSetAnswer, powershell } from '../src/cpu.mjs'
import { findStoreCodex } from '../src/codex.mjs'
import { listNodeProcesses, parseProcessList, processListOrThrow, readProcessList, startKeeper } from '../src/keeperStart.mjs'
import { makeShortcuts } from '../src/newProject.mjs'
import { UTF8_RULE, inUtf8, jsonFault, parsePsJson, withoutMark } from '../src/psText.mjs'
import { parseHolders } from '../src/work/holders.mjs'
import { boardRuns, keepersToStop } from '../start-board.mjs'
import { keepersHere } from '../tools/carry.mjs'
import { watchOnce } from '../tools/watch-boards.mjs'

const KEY = 'sk-ant-FAKEKEY-b1712-0123456789'
const OWN = process.pid
const listing = processes => JSON.stringify({ boot: '2026-12-01T06:00:00Z', logon: null, processes })
// Broken listings, each with the made-up key in a command line: a raw control character (what code page 850 made of →), a plain quote
// in a string (what it made of “), and a text that starts with the key (Node quotes the start of such a text in its error).
const BROKEN = [
  `{"boot":"x","processes":[{"pid":${OWN},"commandLine":"node ${KEY} \u0010 x"}]}`,
  `{"boot":"x","processes":[{"pid":${OWN},"commandLine":"node "${KEY}" x"}]}`,
  `${KEY} {"boot":"x"`,
]
// The reason of each, exactly (chat 1's review of 017ab98d): Node's own words and the position from the end of its message.
const WANT = [
  `Bad control character in string literal at position ${BROKEN[0].indexOf('\u0010')}`,
  `Expected ',' or '}' after property value at position ${BROKEN[1].indexOf(KEY)}`,
  'Unexpected token',
]

test('the rule stands first, before the script and its Stop, and never fails the script', () => {
  assert.ok(inUtf8("$ErrorActionPreference = 'Stop'; x").startsWith(`${UTF8_RULE}\n`))
  assert.ok(inUtf8('x').endsWith('\nx'))
  assert.match(UTF8_RULE, /^try \{ \[Console\]::OutputEncoding = New-Object Text\.UTF8Encoding \$false \} catch \{\}$/)
  assert.equal(withoutMark('\uFEFF{"a":1}'), '{"a":1}')
  assert.equal(withoutMark('a\uFEFF'), 'a\uFEFF', 'only a mark at the start')
  assert.equal(withoutMark(null), '')
})

test("a JSON fault keeps Node's whole words of a known form, the position from its end, and never a piece of the text", () => {
  const fault = text => { try { JSON.parse(text) } catch (error) { return jsonFault(error) } return 'parsed' }
  // Every kind of message JSON.parse gives in this Node, each with its exact words.
  const cases = [
    ['', 'Unexpected end of JSON input'],
    ['[', 'Unexpected end of JSON input'],
    ['{', "Expected property name or '}' at position 1"],
    ['{"a":1 "b"}', "Expected ',' or '}' after property value at position 7"],
    ['[1 2]', "Expected ',' or ']' after array element at position 3"],
    ['{"a" 1}', "Expected ':' after property name at position 5"],
    ['{"a":1,}', 'Expected double-quoted property name at position 7'],
    ['{"a":"x\u0010"}', 'Bad control character in string literal at position 7'],
    ['{"a":1}x', 'Unexpected non-whitespace character after JSON at position 7'],
    ['"abc', 'Unterminated string at position 4'],
    ['"\\x"', 'Bad escaped character at position 2'],
    ['"\\u12"', 'Bad Unicode escape at position 5'],
    ['-', 'No number after minus sign at position 1'],
    ['01', 'Unexpected number at position 1'],
    ['1.', 'Unterminated fractional number at position 2'],
    ['1e', 'Exponent part is missing a number at position 2'],
    ['abc', 'Unexpected token'],
    ['[1,]', 'Unexpected token'],
    // The reviewer's texts with "position <digits>" in them: never a position from the text.
    ['x position 4455667', 'Unexpected token'],
    ['[ position 90210 ]', 'Unexpected token'],
    ['{"p":[position 123456]', 'Unexpected token'],
  ]
  for (const [text, want] of cases) assert.equal(fault(text), want, JSON.stringify(text))
  for (const [at, text] of BROKEN.entries()) {
    assert.equal(fault(text), WANT[at])
    assert.ok(!fault(text).includes(KEY))
  }
  assert.equal(jsonFault(new Error('something else at position 12 x')), 'not JSON')
  assert.equal(jsonFault(new Error(`Unexpected token 's', "${KEY} position 9"... is not valid JSON`)), 'Unexpected token')
  assert.equal(jsonFault(new Error(`Bad thing\nin JSON at position 3`)), 'not JSON', 'one line only')
  assert.equal(jsonFault(null), 'not JSON')
  assert.throws(() => parsePsJson('{', { what: 'the x' }), /^Error: the x was not JSON: Expected property name or '\}' at position 1$/)
  assert.deepEqual(parsePsJson(' \r\n', { empty: [] }), [])
  assert.throws(() => parsePsJson(''), /^Error: the listing was not JSON: Unexpected end of JSON input$/, 'an empty text is no empty list unless the reader says so')
})

test('every reader accepts a byte-order mark', () => {
  const one = { pid: 5, parent: 1, name: 'node.exe', commandLine: 'node →', priority: 8, threads: 3, cpuMs: 10, created: 1, createdText: '1' }
  assert.deepEqual(parseListing(`\uFEFF${JSON.stringify([one])}`).map(row => row.commandLine), ['node →'])
  assert.deepEqual(parseListing('\uFEFF'), [])
  assert.deepEqual([...parseMasks('\uFEFF[{"pid":5,"mask":"3"}]')], [[5, '3']])
  assert.deepEqual(parseSetAnswer('\uFEFF[5,6]'), [5, 6])
  assert.deepEqual(parseSetAnswer('\uFEFF7'), [7])
  assert.deepEqual(parseSetAnswer(''), [])
  assert.deepEqual(parseHolders('\uFEFFHOLDERS [{"pid":5,"name":"a.exe","parent":"b.exe","command":"é"}]').map(row => row.command), ['é'])
  assert.deepEqual(parseProcessList(`\uFEFF${listing([{ pid: OWN, parent: 1, commandLine: 'é' }])}`, { ownPid: OWN }).processes.map(row => row.commandLine), ['é'])
})

test('a broken listing is never an empty one, and says which way it broke without a piece of it', () => {
  for (const text of BROKEN) {
    const want = WANT[BROKEN.indexOf(text)]
    assert.throws(() => parseListing(text), error => error.message === `the process listing was not JSON: ${want}`)
    assert.deepEqual(readProcessList(text, { ownPid: OWN }), { list: null, reason: `the listing was not JSON: ${want}` })
  }
  assert.throws(() => parseMasks('{'), /^Error: the core masks was not JSON/)
  assert.throws(() => parseSetAnswer('{'), /^Error: the set answer was not JSON/)
  assert.equal(parseHolders('HOLDERS {'), null)
  const without = readProcessList(listing([{ pid: 1, parent: 0, commandLine: KEY }]), { ownPid: OWN })
  assert.equal(without.list, null)
  assert.equal(without.reason, `the listing lacks this process (${OWN}) among 1 node process`)
  assert.equal(readProcessList(listing([{ pid: OWN, parent: 1, commandLine: 'x' }]), { ownPid: OWN }).reason, null)
  assert.throws(() => processListOrThrow('{', { ownPid: OWN }), /^Error: the listing was not JSON/)
})

test('the reason reaches each user of the node listing, and no user holds the key', async () => {
  const lacks = listing([{ pid: 1, parent: 0, commandLine: KEY }])
  for (const text of [...BROKEN, lacks]) {
    const words = text === lacks ? `the listing lacks this process (${OWN}) among 1 node process` : `the listing was not JSON: ${WANT[BROKEN.indexOf(text)]}`
    const want = new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    // listNodeProcesses: the one listing start-board's --stop, the watcher and startKeeper use.
    await assert.rejects(listNodeProcesses({ run: async () => text }), error => error.message === words)
    // start-board.mjs --stop: its keepers are never "none" on a broken listing.
    await assert.rejects(keepersToStop({ run: async () => text, dir: 'D:\\P\\worker-board', port: 4999 }), error => error.message === words)
    // start-board.mjs: whether a board runs.
    const runs = await boardRuns(4999, { answers: async () => false, list: async () => text, ports: async () => '', platform: 'win32', dir: 'D:\\P\\worker-board' })
    assert.match(runs.unknown ?? runs.note, want)
    assert.match(runs.unknown ?? runs.note, /; again: /)
    assert.ok(!JSON.stringify(runs).includes(KEY))
    // The watcher: its outcome and its line in board.log.
    const logged = []
    const outcomes = await watchOnce({ boards: [{ folder: 'D:\\P\\worker-board', port: 4999 }], answers: async () => false, listProcesses: () => listNodeProcesses({ run: async () => text }), start: async () => assert.fail('nothing starts'), log: (dir, line) => logged.push(line), keepRecord: async () => {} })
    assert.match(outcomes[0].why, want)
    assert.match(logged[0], want)
    assert.ok(!JSON.stringify([outcomes, logged]).includes(KEY))
    // carry.mjs: the keepers of this folder.
    await assert.rejects(keepersHere('D:\\P\\worker-board', { platform: 'win32', run: async () => text }), error => want.test(error.message) && /^the PC's processes could not be listed \(/.test(error.message) && !error.message.includes(KEY))
    // startKeeper: WMI's answer could not be read, the listing neither: the fallback's line names both.
    const lines = []
    const started = await startKeeper({ dir: 'D:\\P\\worker-board', platform: 'win32', env: {}, run: async () => 'nothing', list: () => listNodeProcesses({ run: async () => text }), spawnChild: () => ({ pid: 77 }), log: (dir, line) => lines.push(line) })
    assert.equal(started.how, 'child')
    assert.match(started.why, /^WMI gave no answer that could be read; the PC's processes could not be listed \(/)
    assert.match(started.why, want)
    assert.match(lines[0], want)
    assert.ok(!JSON.stringify([started.why, lines]).includes(KEY))
  }
})

test('--stop finds its keepers in a listing that reads, and only then', async () => {
  const dir = 'D:\\P\\worker-board'
  const text = listing([{ pid: OWN, parent: 1, commandLine: 'node start-board.mjs --stop' }, { pid: 900, parent: 1, commandLine: `node ${dir}\\server.mjs` }, { pid: 901, parent: 900, commandLine: `node ${dir}\\server.mjs` }])
  assert.deepEqual(await keepersToStop({ run: async () => text, dir, port: 4999 }), [{ pid: 900, children: [901] }])
  assert.deepEqual(await keepersToStop({ run: async () => listing([{ pid: OWN, parent: 1, commandLine: 'x' }]), dir, port: 4999 }), [], 'a listing that reads with no keeper: none')
})

test('each runner gives PowerShell the script behind the rule', async () => {
  const asked = []
  const run = (file, args, options) => { asked.push([file, args]); return Promise.resolve({ code: 0, stdout: '\uFEFFok', stderr: '', error: null }) }
  await powershell('Get-Date', '', 1000, run)
  assert.equal(asked[0][1].at(-1), inUtf8('Get-Date'))
  const calls = []
  await findStoreCodex({ platform: 'win32', execFile: (file, args, options, done) => { calls.push(args); done(null, '\uFEFF') } })
  assert.ok(calls[0].at(-1).startsWith(`${UTF8_RULE}\n`), 'findStoreCodex')
  // Its answer with a mark reads right (it did on main too: trim() takes a mark away; the newest package wins).
  const root = mkdtempSync(join(tmpdir(), 'b1712-codex-'))
  try {
    for (const version of ['2.0.0', '10.0.0']) {
      mkdirSync(join(root, version, 'app', 'resources'), { recursive: true })
      writeFileSync(join(root, version, 'app', 'resources', 'codex.exe'), '')
    }
    const answer = `﻿10.0.0|${join(root, '10.0.0')}\r\n2.0.0|${join(root, '2.0.0')}\r\n`
    assert.equal(await findStoreCodex({ platform: 'win32', execFile: (file, args, options, done) => done(null, answer) }), join(root, '10.0.0', 'app', 'resources', 'codex.exe'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  const made = []
  const icons = await makeShortcuts({ name: 'x board', target: 'n', args: 'a', cwd: 'c', icon: 'i' }, { run: async (file, args) => { made.push(args); return { code: 0, out: '\uFEFFKEPT:C:\\Users\\é\\x.lnk\r\n' } } })
  assert.ok(made[0].at(-1).startsWith(`${UTF8_RULE}\n`), 'makeShortcuts')
  assert.deepEqual(icons.kept, ['C:\\Users\\é\\x.lnk'])
  await assert.rejects(makeShortcuts({ name: 'x board', target: 'n', args: 'a', cwd: 'c', icon: 'i' }, { run: async () => ({ code: 1, out: '\uFEFFAccess to C:\\é → denied\r\n' }) }), /^Error: Access to C:\\é → denied$/)
})
