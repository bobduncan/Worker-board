// B1707 (chat 1, 2026-12-01, after the landing of c34c7328 was refused): a place that has its own small file-system object and hands
// it on to the atomic write (writeAtomic: open, write, rename, rm) must give it all of it, or leave it out. src/landingSetup.mjs had
// `{ readFile, writeFile, mkdir }` and stopped the new project's setup with "fs.rename is not a function". The places with their own
// object that reach the atomic write, found by following every caller (src, server.mjs, tools, start-board.mjs):
//   src/landingSetup.mjs FILES -> codeJobs.allowCodeJobs       (test/landingSetup.test.mjs runs the real setup on made-up folders)
//   src/codeJobs.mjs FILES (default)                             (below)
//   tools/carry.mjs fs (no open, rename or rm) -> carry/record.mjs writeRecord, which falls back to the atomic write's own (below)
//   the `files` of focus, brainstorm, goalsWrite, work/store, work/view, work/requests and accountWatch's default: all have them
//   (their tests write real files by default).
// Each case below runs the real write on made-up folders; the mutants take the rename away.

import assert from 'node:assert/strict'
import { access, copyFile, mkdir, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { allowCodeJobs, denyForcePushes } from '../src/codeJobs.mjs'
import { writeRecord } from '../src/carry/record.mjs'
import { tempDir } from './tempDir.mjs'

test('the record of a backup load or save is written with the file-system object tools/carry.mjs has (no open, rename or rm): whole, nothing beside', async t => {
  const dir = await tempDir(t)
  // The object of tools/carry.mjs, key for key.
  const fs = { readFile, writeFile, mkdir, rm, stat, readdir, utimes, copyFile, access }
  const file = join(dir, 'data', 'carry-record.json')
  await writeRecord(file, { last: { command: 'save', at: 1, branch: 'b', commit: 'c', blobs: {} } }, fs)
  assert.equal(JSON.parse(await readFile(file, 'utf8')).last.command, 'save')
  assert.deepEqual(await readdir(join(dir, 'data')), ['carry-record.json'])
})

test('the project\'s settings are written by the code jobs\' own file object (the default): allow rules, then the deny rules, one file, nothing beside', async t => {
  const project = await tempDir(t)
  assert.equal((await allowCodeJobs({ project, tools: ['A'] })).ok, true)
  assert.equal((await denyForcePushes({ project })).ok, true)
  const settings = JSON.parse(await readFile(join(project, '.claude', 'settings.local.json'), 'utf8'))
  assert.deepEqual(settings.permissions.allow, ['A'])
  assert.ok(settings.permissions.deny.length > 0)
  assert.deepEqual(await readdir(join(project, '.claude')), ['settings.local.json'])
})
