// B1579 (the go-live check, chat 1): the demo board handed its made-up sources to the state thread still unread (a promise), so the
// thread could not copy them, turned off for good, and the demo showed no steps (the step window tests found it). The demo board
// builds in its thread, shows its steps and has no failing state-thread line.

import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOKEN = 'e'.repeat(64)
const freePort = () => new Promise((done, fail) => {
  const probe = createServer()
  probe.on('error', fail)
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)) })
})

test('B1579: the demo board builds its state in its thread, from its made-up sources, and shows its steps', { timeout: 120_000 }, async () => {
  const port = await freePort()
  const board = spawn(process.execPath, [join(ROOT, 'server.mjs'), '--demo', '--port', String(port)], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, WORKER_BOARD_CHILD: '1', WORKER_BOARD_TOKEN: TOKEN }, windowsHide: true })
  try {
    let state = null
    for (let i = 0; i < 240 && state === null; i++) {
      state = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'X-Board-Token': TOKEN } }).then(answer => (answer.ok ? answer.json() : null), () => null)
      if (state === null) await new Promise(done => setTimeout(done, 250))
    }
    assert.notEqual(state, null, 'the demo board did not answer')
    assert.ok((state.backlog ?? []).flatMap(activity => activity.steps ?? []).some(step => step.id === 'B40'), 'the demo shows no step B40')
    assert.deepEqual((state.loops?.failing ?? []).map(one => one.name).filter(name => name.startsWith('state-thread')), [])
  } finally {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(board.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    board.kill()
  }
})
