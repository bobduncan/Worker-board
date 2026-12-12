// B1689 (2026-12-12): the one answer to "was I started directly?" for the board's own files (server.mjs, start-board.mjs, src and
// tools). Before it, 20 files asked it each in its own way; started through a folder link (a junction), 16 of them did nothing and
// ended with 0, which looks as if they worked (chat 4 found it with the test queue's tool, F120). Node gives an imported file's own
// path with every folder link resolved, and argv[1] as it was typed: through a link the two differ.
//
// The rule (chat 4's for F120, settled by chat 1, 2026-12-01 14:49; tools/one-at-a-time.mjs keeps its own copy, because the game has
// one too, and test/startedDirectlyHelper.test.mjs gives both the same cases):
// - no argv[1]: not started (nothing is looked up);
// - the real paths (realpathSync) of argv[1], made absolute, and of the asking file, in lowercase on Windows, match: started,
//   whatever import.meta.main says;
// - they differ, or argv[1] is not found (ENOENT; `-e` with a word, standard input, a worker made from text): an import, but an error
//   when the asking file's import.meta.main === true (`--entry-url`, a preload that replaces argv[1]);
// - a path that cannot be read otherwise (a virus scanner holds it a moment), or the asking file's own path not found: an import when
//   import.meta.main === false, else (true, or a Node that does not say) an error. An import never ends the program that imports
//   it: the live board imports tools while it runs.
// import.meta.main is only a safety net (it is still experimental in Node 24): it never decides that a file was started.
//
// Each file gives ranDirectly its own whole import.meta: a helper that read its own import.meta.main would always get false, and
// three odd starts would end with 0 and nothing done. An error is one line on stderr (the file, what was typed or the failure, and
// that nothing was started) and an end with 1, never 0: an error only thrown gave 13 to 16 lines. Node's own modules only, because
// start-board.mjs and tools/watch-boards.mjs load very little.

import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/**
 * Whether `self` was started itself (true) or only imported (false); throws when it cannot tell (the rule above). `main` is the
 * asking file's import.meta.main; null stands for "not known". `real` is realpathSync, given so a test can make a path fail.
 */
export function startedDirectly({ argv1 = process.argv[1], self, main = null, real = realpathSync } = {}) {
  if (!argv1) return false
  const whole = (one) => (process.platform === 'win32' ? real(one).toLowerCase() : real(one))
  let own
  let typed = null
  try {
    own = whole(self)
    try {
      typed = whole(resolve(argv1))
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  } catch (error) {
    if (main === false) return false
    throw error
  }
  if (typed === own) return true
  if (main === true) throw new Error(`started as ${argv1}, which is ${typed === null ? 'no file path' : 'another file'}; start it by its path`)
  return false
}

/** How the error line names a file: its path in the board's folder, else the whole path. */
export function nameOf(self) {
  const inside = relative(ROOT, self)
  return inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside.split(sep).join('/') : self
}

/**
 * The question every board file asks before it does its work: `if (ranDirectly(import.meta)) { ... }`. When it cannot tell, it
 * writes one line on stderr and ends the program with 1 itself, so nothing is started and nothing ends with 0.
 */
export function ranDirectly(meta, { argv1 = process.argv[1], real = realpathSync, write = (line) => process.stderr.write(line), exit = (code) => process.exit(code) } = {}) {
  const self = fileURLToPath(meta.url)
  try {
    return startedDirectly({ argv1, self, main: meta.main === undefined ? null : meta.main, real })
  } catch (error) {
    write(`${nameOf(self)}: cannot tell whether it was started itself, so nothing was started: ${error.message}\n`)
    exit(1)
    return false
  }
}
