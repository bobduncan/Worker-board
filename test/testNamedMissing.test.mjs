// F161 (2026-12-10: chat 4 named work/doneDays and perf/perfProbes by a wrong path, and the run looked green without running them):
// tools/test.mjs refuses a named test file that is not there, and a glob that matches nothing, before anything starts.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { cliOf, missingNamed, valueOptions } from '../tools/test.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

test('the named files that are not there: plain paths, globs (both slashes), allow-empty, and node\'s own words left alone', () => {
  const at = { cwd: ROOT }
  // As node --test reads them: these run files, so none is refused.
  assert.deepEqual(missingNamed(['test/work/*.test.mjs', 'test\\work\\*.test.mjs', 'test/childTemp.mjs', 'test\\childTemp.mjs', join(ROOT, 'test', 'childTemp.mjs'), 'test/**/*.test.mjs'], at), [])
  // Options and their values are node's, never files.
  assert.deepEqual(missingNamed(['--test-name-pattern', 'no such file', '--test-name-pattern=x', '--test-only', '--test-shard', '1/2', 'test/childTemp.mjs'], at), [])
  // Every one that is not there is named, in order.
  assert.deepEqual(missingNamed(['test/work/doneDays-f161.test.mjs', 'test/childTemp.mjs', 'test/perf/perfProbes-f161.test.mjs', 'test/zz-f161-none/*.test.mjs'], at),
    ['test/work/doneDays-f161.test.mjs', 'test/perf/perfProbes-f161.test.mjs', 'test/zz-f161-none/*.test.mjs'])
  // --allow-empty lets a glob match nothing, never a plain path.
  assert.deepEqual(missingNamed(['test/zz-f161-none/*.test.mjs', 'test/nope-f161.test.mjs'], { ...at, allowEmpty: true }), ['test/nope-f161.test.mjs'])
  assert.equal(cliOf(['--allow-empty', 'a']).allowEmpty, true)
  assert.equal(cliOf(['a']).allowEmpty, false)
})

/** tools/test.mjs started for real from the checkout, outside this test's runner (NODE_TEST_CONTEXT would make it refuse first). */
function run(...words) {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  return spawnSync(process.execPath, ['tools/test.mjs', ...words], { cwd: ROOT, env, encoding: 'utf8', windowsHide: true, timeout: 120_000 })
}

test('a run that names a missing file, or a glob that matches nothing, ends with 2 and names each before anything starts', { timeout: 300_000 }, () => {
  const named = run('test/childTemp.mjs', 'test/work/doneDays-f161.test.mjs', 'test/perf/perfProbes-f161.test.mjs')
  assert.equal(named.status, 2, `F161: the run went on: ${named.stdout.slice(-400)}${named.stderr.slice(-400)}`)
  assert.match(named.stderr, /^tools\/test\.mjs: no test file at: test\/work\/doneDays-f161\.test\.mjs, test\/perf\/perfProbes-f161\.test\.mjs \(nothing was started\)$/m)
  assert.doesNotMatch(named.stdout, /^ℹ tests /m, 'nothing ran, not even the file that is there')
  const glob = run('test/zz-f161-none/*.test.mjs')
  assert.equal(glob.status, 2, `F161: the run went on: ${glob.stdout.slice(-400)}${glob.stderr.slice(-400)}`)
  assert.match(glob.stderr, /no test file at: test\/zz-f161-none\/\*\.test\.mjs \(nothing was started\)/)
})

test('F162: the options that take a value come from node\'s own help: a value word after each is no file, a flag\'s next word is one', () => {
  const help = ['Options:', '  -r, --require=...           CommonJS module to preload', '  --experimental-test-isolation, --test-isolation=...', '  --test-only                 run tests with only', '  --env-file=...              set environment variables', '                              --require-module is true'].join('\n')
  assert.deepEqual([...valueOptions(help)].toSorted(), ['--env-file', '--experimental-test-isolation', '--require', '--test-isolation', '-r'])
  assert.equal(valueOptions('').size, 0)
  // This node's own help: every option chat 1 named, and those the runner already met, take their value as the next word.
  const at = { cwd: ROOT }
  for (const option of ['--env-file', '--test-coverage-include', '--test-coverage-exclude', '--test-isolation', '--watch-path', '--test-name-pattern', '--test-skip-pattern', '--test-shard', '--test-reporter', '--test-reporter-destination', '--test-concurrency', '--test-timeout', '--import', '--require', '-r']) {
    assert.deepEqual(missingNamed([option, 'no-such-value-f162', 'test/childTemp.mjs'], at), [], `${option} takes the next word as its value`)
  }
  // A flag (no value) leaves the next word a file: one that is not there is named.
  assert.deepEqual(missingNamed(['--experimental-test-module-mocks', 'test/nope-f162.test.mjs'], at), ['test/nope-f162.test.mjs'])
})
