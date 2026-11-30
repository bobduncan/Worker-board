// src/redStep.mjs files one fix step per red test file: once, never for a file that an open step of its kind names (from S9's pass,
// which went with the separate full run on 2026-11-30; the daily run of landScriptFull uses it, and "no refusal for a known unstable
// test" may use it later).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { RETRY_MS, fileRedSteps, filesOfOpenSteps, readJson } from '../src/redStep.mjs'

const TITLE = /^Red on main:/
const NOW = Date.parse('2026-11-30T16:00:00Z')
const item = (title, state, ...lines) => ({ head: new Map([['Title', title], ['State', state]]), sections: new Map([['Description', lines]]) })
const store = (...items) => ({ items: new Map(items.map((one, at) => [`B${at + 1}`, one])), activities: [{ name: 'Board' }] })
const owed = (key, ...files) => ({ key, files, step: fresh => ({ title: `Red on main: ${fresh.length} file(s)`, text: [`Failing files: ${fresh.join(', ')}.`] }) })

/** A record of its own, and a filing with `over`: `{ ids, made, said, file, filing }`. */
function world() {
  const dir = mkdtempSync(join(os.tmpdir(), 'red-step-'))
  const filed = join(dir, 'filed.json')
  const made = []
  const said = []
  const filing = (over = {}) => fileRedSteps({
    owed: [owed('red a', 'test/a.test.mjs')], filed, title: TITLE, by: 'Filed by the board itself.', now: NOW, say: line => said.push(line),
    read: async () => store(), make: async (call) => { made.push(call); return { ok: true, result: { id: `B90${made.length}` } } }, ...over,
  })
  return { dir, filed, made, said, filing }
}

test('a red file gets one fix step, as a board fix, with its lines and who filed it; the next calls file nothing more; another key gets its own', async () => {
  const { dir, filed, made, filing } = world()
  try {
    assert.deepEqual(await filing(), ['B901'])
    assert.deepEqual(made, [{ action: 'new', title: 'Red on main: 1 file(s)', activity: 'Board', priority: 'fix', text: ['Failing files: test/a.test.mjs.', 'Filed by the board itself.'] }])
    assert.deepEqual(readJson(filed), { 'red a': { files: ['test/a.test.mjs'], at: new Date(NOW).toISOString(), id: 'B901' } })
    assert.deepEqual(await filing({ now: NOW + 10 * RETRY_MS }), [], 'once, also long after')
    assert.deepEqual(await filing({ owed: [owed('red a', 'test/a.test.mjs'), owed('red b', 'test/b.test.mjs')] }), ['B902'])
    assert.deepEqual(Object.keys(readJson(filed)), ['red a', 'red b'], 'the first one is still there')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a file that an open step of its kind names gets no second step, and the others are named alone; a done, a dropped and another kind of step do not count', async () => {
  const { dir, made, filing } = world()
  try {
    const open = item('Red on main: 1 file(s)', 'refined', 'Failing files: test/a.test.mjs, test/work/c.test.mjs.')
    assert.deepEqual([...filesOfOpenSteps(store(open), TITLE)], ['test/a.test.mjs', 'test/work/c.test.mjs'])
    assert.deepEqual([...filesOfOpenSteps(null, TITLE)], [])
    assert.deepEqual(await filing({ read: async () => store(open) }), [], 'it has its step')
    assert.deepEqual(await filing({ read: async () => store(open), owed: [owed('red ab', 'test/a.test.mjs', 'test/b.test.mjs')] }), ['B901'])
    assert.deepEqual(made[0].text[0], 'Failing files: test/b.test.mjs.')
    const closed = ['done', 'dropped'].map(state => item('Red on main: 1 file(s)', state, 'test/a.test.mjs'))
    const later = store(...closed, item('Another step', 'refined', 'test/a.test.mjs'))
    assert.deepEqual(await filing({ read: async () => later, now: NOW + RETRY_MS }), [], 'the same red result had its step, so it files none once that one is closed')
    assert.deepEqual(await filing({ read: async () => later, owed: [owed('red later', 'test/a.test.mjs')] }), ['B902'], 'a later one does')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a refused filing is said and tried again only after RETRY_MS, and so is one cut off by a stop; one whose call throws is tried again at the next call; a store that cannot be read, or has no place for it, files nothing', async () => {
  const { dir, filed, made, said, filing } = world()
  try {
    assert.deepEqual(await filing({ make: async () => ({ ok: false, status: 409 }) }), [])
    assert.deepEqual(said, ['the work API refused the fix step "Red on main: 1 file(s)": status 409'])
    assert.equal(readJson(filed)['red a'].refused, 'status 409')
    assert.deepEqual(await filing({ now: NOW + RETRY_MS - 1 }), [], 'not yet')
    assert.deepEqual(await filing({ now: NOW + RETRY_MS }), ['B901'])
    // A stop between the mark and the answer.
    writeFileSync(filed, JSON.stringify({ 'red a': { files: ['test/a.test.mjs'], at: new Date(NOW).toISOString(), pending: true } }))
    assert.deepEqual(await filing({ now: NOW + RETRY_MS - 1 }), [])
    assert.deepEqual(await filing({ now: NOW + RETRY_MS }), ['B902'])
    // A call that throws: its own mark goes, and one that another call wrote meanwhile stays.
    writeFileSync(filed, '{}')
    await assert.rejects(filing({
      make: async () => {
        assert.equal(readJson(filed)['red a'].pending, true, 'the mark comes before the call')
        writeFileSync(filed, JSON.stringify({ ...readJson(filed), other: { id: 'B7' } }))
        throw new Error('the work API is down')
      },
    }), /the work API is down/)
    assert.deepEqual(readJson(filed), { other: { id: 'B7' } })
    await assert.rejects(filing({ read: async () => { throw new Error('the store is held') } }), /the store is held/)
    assert.deepEqual(await filing({ read: async () => ({ items: new Map(), activities: [] }) }), [], 'no activity of the board')
    assert.deepEqual(readJson(filed), { other: { id: 'B7' } }, 'no mark left')
    assert.deepEqual(await filing(), ['B903'])
    assert.equal(made.length, 3)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
