// Workers mod 0.49.0 (0.48.0, 0.47.0, 0.46.0, 0.45.0,0.44.0, 0.43.0, 0.42.0, 0.41.0, 0.40.0, 0.39.0, 0.38.1, 0.38.0, 0.37.1, 0.37.0, 0.36.0, 0.35.0, 0.34.0, 0.33.0, 0.32.0, 0.31.2, 0.31.1, 0.31.0, 0.30.0, 0.29.1, 0.29.0 and 0.28.0 before it): the version stands the same in the plugin's manifest and in the mod's code (the header every call to
// the board carries), and the manifest's release note names what this release does.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const mod = path => fileURLToPath(new URL(`../mods/workers/${path}`, import.meta.url))

test('0.49.0 stands in the manifest and in MOD_VERSION, and the release note says what it does', async () => {
  const manifest = JSON.parse(await readFile(mod('.claude-plugin/plugin.json'), 'utf8'))
  const code = (await readFile(mod('hooks/board.ts'), 'utf8')).match(/export const MOD_VERSION = '([^']+)'/)?.[1]
  assert.equal(manifest.version, '0.49.0')
  // 0.49.0 (B1927): the asset action's seconds.
  assert.ok(manifest.description.includes('0.49.0 (B1927): the work tool\'s asset action takes seconds'), '0.49.0')
  // 0.48.0 (B1643): the Workers pane marks Running tests and Waiting for a test slot as at work.
  assert.ok(manifest.description.includes('0.48.0 (B1643): the Workers pane marks the board\'s two new statuses of a worker, Running tests'), '0.48.0')
  // 0.35.0 (B1274): the probe's note and its removal's.
  assert.ok(manifest.description.includes('0.34.0: a probe, observe only') && manifest.description.includes('0.35.0: the probe is gone') && manifest.description.includes('0.36.0: the work tool offers touches') && manifest.description.includes('0.37.0 (B417)') && manifest.description.includes('0.37.1 (B1586)') && manifest.description.includes('0.38.0 (B421)') && manifest.description.includes('0.38.1: a load of the mod inside a running chat') && manifest.description.includes('0.39.0 (P3): the work tool offers line') && manifest.description.includes('forYouText'), 'the notes')
  // 0.32.0, point 3 (chat 1's verifier 2, finding 16): the block/unblock `on` text keeps "unblock without on" and names the board's wait time.
  const register = await readFile(new URL('../mods/workers/hooks/register.tsx', import.meta.url), 'utf8')
  const on = register.match(/on: \{ type: 'string', description: '((?:[^'\\]|\\.)*)' \}/)?.[1] ?? ''
  assert.ok(on.includes('without "on" to clear what the step waits for'), 'unblock without on')
  assert.ok(on.includes('90 minutes unless set') && !on.includes('90 minutes of running time'), 'the wait time is the board\'s')
  // 0.40.0 (B1647): a call that runs at the load and then starts background work.
  assert.ok(manifest.description.includes('0.40.0 (B1647): a call that still runs at a load of the mod'), '0.40.0')
  // 0.41.0 (B1648): whether a helper runs.
  assert.ok(manifest.description.includes('0.41.0 (B1648): an idle chat with background work also tells the board whether a helper runs'), '0.41.0')
  // 0.42.0 (B1652): the short summary of the chats at rest.
  assert.ok(manifest.description.includes('0.42.0 (B1652): the main chat, the Advisor, its helper and the Product owner compact to one short summary'), '0.42.0')
  // 0.43.0 (B1653): the Compacting status and the typing hold.
  assert.ok(manifest.description.includes('0.43.0 (B1653): while the chat compacts, the board reads Compacting'), '0.43.0')
  // 0.44.0 (B1737): an open popup or question after a load has no time limit.
  assert.ok(manifest.description.includes('0.44.0 (B1737): after a load, a popup or a question form still open'), '0.44.0')
  // 0.45.0 (B1645): the small remarks of the check of 0.38.1, and no chat name with a colon.
  assert.ok(manifest.description.includes('0.45.0 (B1645, small remarks of the check of 0.38.1)') && manifest.description.includes('no chat joins under a name with a colon'), '0.45.0')
  // 0.46.0 (B1696): a workflow stopped or paused in the app ends by the app's own record of its run.
  assert.ok(manifest.description.includes('0.46.0 (B1696): a workflow the person stopped or paused in the app') && manifest.description.includes('a resume of the run ends the older task'), '0.46.0')
  // 0.47.0 (B1640): the record's time, the report's unsure, the Git pane's row.
  assert.ok(manifest.description.includes('0.47.0 (B1640, small review remarks)') && manifest.description.includes('an idle report says unsure'), '0.47.0')
  assert.equal(code, manifest.version)
  for (const part of ['0.28.0:', 'board\'s own status', '(board not reached)', 'Product owner', 'RESTARTING envelope', '0.29.0:', 'asset action', '0.30.0:', 'turn runs on', 'typedAt and enteredAt', 'two missed pings', 'Monitor', '0.29.1:', 'whatever the order', 'reload or a new process', 'detached', '0.31.0:', 'lazy clear', 'never holds the worker', 'clearWhy', 'merged into one prompt', '0.31.1', 'within 5 s whatever hangs', 'subagent', 'sleeps no more', 'size or time changed', '0.31.2', 'whatever was queued ahead', 'keeps its asks open', 'keeps its request id', '0.32.0:', 'whole text in the prompt', 'previous process typed', 'given back, stopped or dropped', 'wait on a chat', 'keeps that turn', 'judge word', '0.33.0', 'line-waiting', 'tried again first', 'taken already']) assert.ok(manifest.description.includes(part), part)
})
