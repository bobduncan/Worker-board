// The end of the queue test files (test/helpers/queueLeftovers.mjs, the flags plan): a command that waits for its flag also ends at the
// all-end file, one that still runs is named by its number and start time and never stopped, and the check never runs without its
// preload: only in the env the file gives its own processes, the NODE_OPTIONS before it kept, a file that cannot have it fails.
import '../src/gitEnv.mjs' // first (F125)
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'

import { allEndSeen, queueLeftovers, stillRunning } from './helpers/queueLeftovers.mjs'

const scratch = mkdtempSync(join(tmpdir(), 'queue-leftovers-test-'))
const children = new Set()
let counter = 0
after(() => {
  for (const child of children) child.kill()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const newFolder = () => {
  const folder = join(scratch, `file-${++counter}`)
  mkdirSync(folder)
  return folder
}
/** A command as the queue test files start theirs: it runs until `flag` is there, or `allEnd` when given (allEndSeen). */
function command(env, flag, allEnd = null) {
  const code = `const t = setInterval(() => { if (require('fs').existsSync(${JSON.stringify(flag)})${allEnd === null ? '' : ` || ${allEndSeen(allEnd)}`}) clearInterval(t) }, 20)`
  const child = spawn(process.execPath, ['-e', code], { env, stdio: 'ignore', windowsHide: true })
  children.add(child)
  const done = new Promise(resolve => child.on('close', code => { children.delete(child); resolve(code) }))
  return { child, done }
}
async function until(check, what, ms = 20000) {
  for (const end = Date.now() + ms; !check(); await new Promise(resolve => setTimeout(resolve, 20))) if (Date.now() > end) assert.fail(`timed out waiting for ${what}`)
}
async function within(done, ms = 15000) {
  let timer = null
  const code = await Promise.race([done, new Promise(resolve => { timer = setTimeout(() => resolve(`not ended in ${ms / 1000} s`), ms) })])
  clearTimeout(timer)
  return code
}

test('a command that waits for its flag also ends at the all-end file; one that still runs is named by its number and start time, never by its number alone', { timeout: 60000 }, async () => {
  const check = queueLeftovers(newFolder())
  const own = join(scratch, `all-end-${++counter}`)
  const run = command({ ...process.env, NODE_OPTIONS: check.nodeOptions }, join(scratch, `never-${++counter}`), own)
  let noted = []
  try {
    await until(() => check.startsNoted().some(one => one.pid === run.child.pid), 'the command noting its start')
    noted = check.startsNoted().filter(one => one.pid === run.child.pid)
    assert.deepEqual(stillRunning(noted).map(one => one.pid), [run.child.pid], 'it runs: named')
    assert.deepEqual(stillRunning(noted.map(one => ({ ...one, at: one.at - 60_000 }))), [], 'the same number with another start time is another process')
  } finally {
    writeFileSync(own, '')
  }
  assert.equal(await within(run.done), 0, 'it ended at the all-end file')
  assert.deepEqual(stillRunning(noted), [], 'it runs no more')
})

test('the end of a file writes the all-end file first, FAILS naming a command that still runs, and stops none', { timeout: 60000 }, async () => {
  const folder = newFolder()
  const check = queueLeftovers(folder)
  const flag = join(scratch, `flag-${++counter}`)
  const ends = command({ ...process.env, NODE_OPTIONS: check.nodeOptions }, join(scratch, `never-${++counter}`), check.allEnd)
  const stays = command({ ...process.env, NODE_OPTIONS: check.nodeOptions }, flag)
  try {
    await until(() => [ends, stays].every(run => check.startsNoted().some(one => one.pid === run.child.pid)), 'both noting their start')
    await assert.rejects(check.atEnd({ graceMs: 1000 }), error => {
      assert.match(error.message, new RegExp(`this file left 1 process\\(es\\) running \\(none was stopped\\): pid ${stays.child.pid}, started \\d{4}-`))
      return true
    })
    assert.equal(await within(ends.done), 0, 'the one that waits for the all-end file ended at it')
    assert.equal(stays.child.exitCode, null, 'the one left was not stopped')
    assert.equal(existsSync(folder), false, 'the folder is removed all the same')
  } finally {
    writeFileSync(flag, '')
  }
  assert.equal(await within(stays.done), 0)
})

test('the preload goes only into the env given to the file\'s processes: the runner\'s NODE_OPTIONS stays as it was, a NODE_OPTIONS set before is kept, the path is quoted', () => {
  const before = process.env.NODE_OPTIONS
  const check = queueLeftovers(newFolder(), { base: '--max-old-space-size=4096' })
  assert.equal(process.env.NODE_OPTIONS, before, 'the runner\'s own is untouched')
  assert.match(check.nodeOptions, /^--max-old-space-size=4096 --import="file:\/\/\/?[^"]+note-start\.mjs"$/)
  const plain = spawnSync(process.execPath, ['-e', ''], { env: process.env, windowsHide: true })
  assert.equal(check.startsNoted().some(one => one.pid === plain.pid), false, 'a process started with the runner\'s env is not noted')
  const given = spawnSync(process.execPath, ['-e', ''], { env: { ...process.env, NODE_OPTIONS: check.nodeOptions }, windowsHide: true })
  assert.equal(check.startsNoted().some(one => one.pid === given.pid), true, 'one started with the given env is')
})

test('a file whose preload cannot be written, or whose first start is not noted, fails at once: it never runs without the check', () => {
  assert.throws(() => queueLeftovers(join(scratch, 'no-such-folder')), /ENOENT/)
  assert.throws(() => queueLeftovers(newFolder(), { base: '--no-such-node-option' }), /the leftover check cannot note a start/)
})
