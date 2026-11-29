// F89 (2026-11-28, chat 1): the repo-wide guard tests, one list (test/guard-files.json), read by tools/test.mjs --guards, which
// land.ps1 runs first in its gate's worktree and a builder runs before land.ps1 (roles/worker.md). Four go-lives of 2026-11-28 (the
// retro tab, B1579, B1586, F74) each lost about an hour of the line on failures this set finds in about 10 s.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const GUARD_LIST = 'test/guard-files.json'

/**
 * The guard files of `root`, as the list names them (repository paths with forward slashes), or null when the list is not there. A
 * list that cannot be read, names no file, or names one that is not there throws: a guard set that silently shrank would let its
 * rule's breaks through.
 */
export function guardFiles(root) {
  const list = join(root, ...GUARD_LIST.split('/'))
  if (!existsSync(list)) return null
  let files
  try {
    files = JSON.parse(readFileSync(list, 'utf8')).files
  } catch (error) {
    throw new Error(`${GUARD_LIST} cannot be read: ${error.message}`)
  }
  if (!Array.isArray(files) || files.length === 0 || !files.every((one) => typeof one === 'string' && one.endsWith('.test.mjs'))) {
    throw new Error(`${GUARD_LIST} names no test files`)
  }
  const missing = files.filter((one) => !existsSync(join(root, ...one.split('/'))))
  if (missing.length > 0) throw new Error(`${GUARD_LIST} names files that are not there: ${missing.join(', ')}`)
  return files
}
