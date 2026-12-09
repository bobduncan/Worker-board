// F149 (2026-12-09): a temporary folder of its own for each test file of a run of tools/test.mjs, so the run can say what each file
// left behind (brief .claude/overview/briefs/f149-temp-per-file.md). runTests gives node --test (and tools/orderedRun.mjs, to its
// run()) `--import=<this file>`, which node runs once in each test file's own process (NODE_TEST_CONTEXT child-v8, argv[1] the file),
// never in the processes a test starts. Here, and only when runTests named the run's root (ROOT_ENV), this sets TMP, TEMP and TMPDIR
// to `<root>/<folderNameOf(file)>`: os.tmpdir() reads them at each call, so mkdtemp, testDir/tempDir and every process the test
// starts (they inherit the env) put their folders there. Beside the folder, `<name>.file` holds the file's path, which runTests reads
// to name the file in its line. A plain `node --test`, or a test that starts node itself, has no ROOT_ENV, or a TMP already inside the
// root: nothing changes. A failure here never fails the file: it says so once and the file keeps the run's TMP.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, resolve } from 'node:path'

/** The run's root, named by runTests (tools/test.mjs FILE_TEMP_ENV; test/fileTemp.test.mjs holds the two equal). */
export const ROOT_ENV = 'TEST_FILE_TEMP_ROOT'
/** The end of the name of the file beside a test file's folder that holds the test file's path. */
export const NAME_END = '.file'

const slashed = (path) => path.replace(/\\/g, '/')

/**
 * The folder of a test file in the run's root: its base name without `.test.mjs`, at most 12 characters, then 6 hex characters of
 * its path's hash, so two files of one base name differ and the path stays short (chat 1: Windows tools break near 260). PURE.
 */
export function folderNameOf(file) {
  const base = basename(slashed(file)).replace(/\.test\.[cm]?js$/i, '').replace(/\.[cm]?js$/i, '').replace(/[^\w.-]/g, '_').slice(0, 12)
  const hash = createHash('sha1').update(slashed(file).toLowerCase()).digest('hex').slice(0, 6)
  return `${base}-${hash}`
}

/** Whether `path` is `root` or inside it, letter case aside (Windows). PURE. */
export function insideOf(path, root) {
  const rel = relative(resolve(root), resolve(path))
  return rel === '' || (!rel.startsWith('..') && !/^[a-z]:/i.test(rel))
}

/** Whether this process takes a folder of its own: a test file's process of a run that named its root, not yet inside it. PURE. */
export function takesOwn({ env, argv1 }) {
  const root = env[ROOT_ENV]
  if (!root || env.NODE_TEST_CONTEXT !== 'child-v8' || !argv1) return false
  const now = env.TMP || env.TEMP || ''
  return now === '' || !insideOf(now, root)
}

/** Takes the folder (see the head of this file); its path, or null when this process takes none. */
export function takeOwn({ env = process.env, argv1 = process.argv[1], cwd = process.cwd() } = {}) {
  if (!takesOwn({ env, argv1 })) return null
  const file = slashed(relative(cwd, resolve(cwd, argv1)))
  const name = folderNameOf(file)
  const dir = join(env[ROOT_ENV], name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(env[ROOT_ENV], `${name}${NAME_END}`), file)
  env.TMP = dir
  env.TEMP = dir
  env.TMPDIR = dir
  return dir
}

if (process.env[ROOT_ENV]) {
  try {
    takeOwn()
  } catch (error) {
    process.stderr.write(`tools/fileTemp.mjs: no temporary folder of its own for this file (${error.code ?? error.message}): it keeps the run's\n`)
  }
}
