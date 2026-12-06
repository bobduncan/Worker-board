// B1705: server.mjs's own `wake` port of the sync check, run from its source with what the test gives it (never a copy).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const SERVER = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')

export function serverWake(box) {
  const from = SERVER.indexOf('        wake: async ({ chat, id, text, key }) => {')
  const to = SERVER.indexOf('        // B1693 (chat 1\'s review): old-hold\'s failed words closed', from)
  assert.ok(from >= 0 && to > from, 'server.mjs holds the sync check\'s wake')
  const code = SERVER.slice(from, to).replace(/^\s*wake: /, '').replace(/,\s*$/, '')
  const names = ['sendWord', 'sendOnce', 'workWords', 'randomBytes', 'workDir', 'store', 'readState', 'clock', 'config', 'keep']
  return new Function(...names, `return (${code})`)(...names.map(name => box[name]))
}
