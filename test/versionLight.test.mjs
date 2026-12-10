// B1771: GET /api/version, the light version read of the go-live's come-back check: the running process's commit, since and canRestart and
// the files it could not read at its start, with no state build, for the page's token only; a board handed no such read answers a 404 (as an
// older board does, which land.ps1 then reads from /api/state).
import assert from 'node:assert/strict'
import { request } from 'node:http'
import test from 'node:test'

import { createBoard } from '../server.mjs'

const TOKEN = 'b'.repeat(64)

const listen = async (t, options) => {
  const server = createBoard({ token: TOKEN, getState: async () => { throw new Error('the version read must never build the state') }, ...options })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return server.address().port
}

const get = (port, path, headers) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, headers }, res => {
    const chunks = []
    res.on('data', chunk => chunks.push(chunk))
    res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }))
  })
  req.on('error', reject)
  req.end()
})

test('the version read gives the process\'s own commit, since, canRestart and unread files, and builds no state', async t => {
  const own = { version: { commit: 'abc1234', since: 1700000000000, canRestart: true }, unread: [{ file: 'outbox.jsonl', code: 'EBUSY', since: 1700000000000 }] }
  const port = await listen(t, { versionLight: () => own })
  const answer = await get(port, '/api/version', { 'X-Board-Token': TOKEN })
  assert.equal(answer.status, 200)
  assert.deepEqual(JSON.parse(answer.text), own)
})

test('the version read is for the page\'s token only', async t => {
  const port = await listen(t, { versionLight: () => ({ version: { commit: 'abc1234', since: 1, canRestart: false }, unread: [] }) })
  assert.equal((await get(port, '/api/version', {})).status, 403)
  assert.equal((await get(port, '/api/version', { 'X-Board-Token': 'c'.repeat(64) })).status, 403)
})

test('a board handed no version read answers a 404, as an older board does', async t => {
  const port = await listen(t, {})
  assert.equal((await get(port, '/api/version', { 'X-Board-Token': TOKEN })).status, 404)
})
