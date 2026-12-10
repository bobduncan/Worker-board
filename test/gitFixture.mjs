// F147 part 1 (G1): fewer git starts in the tests. A test that needs made-up repositories builds them once per test file (its own
// process) as a template, and each case gets a copy of the folder: no `git init`, `config`, `add`, `commit`, `clone` or `push` per case.
// The copy is the same repositories at a new place: the template's own path, wherever git wrote it into a repository's config (a
// remote's url), is written to the copy's path, in every form git may have kept it (back or forward slashes). Nothing else in a
// repository names its own folder unless a test adds worktrees, which it does after the copy, in the copy.

import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const templates = new Map()
const made = []
process.once('exit', () => {
  for (const dir of made) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch {}
  }
})

/**
 * The template `name`, built once in this process by `build(dir)` in a folder of its own (removed when the process ends): its
 * `{ dir, ...what build answered }`. Every caller of the same name gets the same one, also when they ask at the same time.
 */
export function templateOf(name, build) {
  if (!templates.has(name)) {
    templates.set(name, (async () => {
      const dir = await mkdtemp(join(tmpdir(), `git-template-${name}-`))
      made.push(dir)
      const answer = await build(dir)
      return { ...(answer ?? {}), dir }
    })())
  }
  return templates.get(name)
}

/** The forms of a folder's path that git may have written, longest first: back slashes escaped (a config value), back slashes, forward slashes. */
const formsOf = dir => {
  const back = dir.replaceAll('/', '\\')
  return [back.replaceAll('\\', '\\\\'), back, dir.replaceAll('\\', '/')]
}

/** Every repository config under `dir`: `<repo>/.git/config` and a bare repository's own `config` (beside its HEAD). */
async function configsUnder(dir) {
  const found = []
  const walk = async (folder, depth) => {
    let entries = []
    try { entries = await readdir(folder, { withFileTypes: true }) } catch { return }
    const names = new Set(entries.map(entry => entry.name))
    if (names.has('config') && names.has('HEAD') && names.has('objects')) found.push(join(folder, 'config'))
    if (depth === 0) return
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'objects' || entry.name === 'node_modules') continue
      await walk(join(folder, entry.name), entry.name === '.git' ? 0 : depth - 1)
    }
  }
  await walk(dir, 4)
  return found
}

/**
 * Copies the template's folder into `to` (made or merged) and writes `to` for the template's own path in every repository config
 * of the copy. PURE of git: it starts no program.
 */
export async function copyTemplate(template, to) {
  await cp(template.dir, to, { recursive: true })
  const into = formsOf(to)
  const pairs = formsOf(template.dir).map((form, index) => [form, into[index]])
  for (const file of await configsUnder(to)) {
    const text = await readFile(file, 'utf8')
    let next = text
    for (const [from, into] of pairs) next = next.split(from).join(into)
    if (next !== text) await writeFile(file, next)
  }
  return to
}

/** Removes a copy (for a test's own teardown). */
export const removeCopy = dir => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
