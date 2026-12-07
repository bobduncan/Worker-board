// B1699: test/memoryFiles.mjs stands in for the disk in tests of the store. The same steps on a real temporary folder and in
// memory give the same answers and error codes. What failing looks like: a test passes on files that behave unlike real ones.

import assert from 'node:assert/strict'
import * as disk from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'

import { memoryFiles } from './memoryFiles.mjs'
import { tempDir } from './tempDir.mjs'

/** What a step answers, or the code it fails with. */
const said = work => work().then(value => ({ value: value ?? null }), error => ({ code: error.code }))

/** The steps, on `fs` in the folder `dir` (which is there on disk, and is made in memory by the first mkdir). */
async function play(fs, dir) {
  const at = name => join(dir, name)
  const read = name => said(() => fs.readFile(at(name), 'utf8'))
  const list = () => said(async () => (await fs.readdir(dir)).sort())
  const out = {}
  await fs.mkdir(dir, { recursive: true })
  out['an empty folder'] = await list()
  out['a missing file'] = await read('a.md')
  out['the stats of a missing file'] = await said(() => fs.stat(at('a.md')))
  out['a missing folder'] = await said(() => fs.readdir(at('none')))
  out['a write into a missing folder'] = await said(() => fs.writeFile(at('none/a.md'), 'x'))
  out['a new file'] = await said(() => fs.writeFile(at('a.md'), 'one', { flag: 'wx' }))
  out['a new file where one is'] = await said(() => fs.writeFile(at('a.md'), 'two', { flag: 'wx' }))
  out['it holds the first text'] = await read('a.md')
  out['a read without an encoding'] = await said(() => fs.readFile(at('a.md')))
  out['a write over it'] = await said(() => fs.writeFile(at('a.md'), 'three'))
  out['it holds the new text'] = await read('a.md')
  out['its size is in bytes'] = await said(async () => { await fs.writeFile(at('c.md'), 'lamp · 5'); return (await fs.stat(at('c.md'))).size })
  await fs.writeFile(at('b.md'), 'other')
  out['a rename over a file'] = await said(() => fs.rename(at('b.md'), at('a.md')))
  out['the target holds its text'] = await read('a.md')
  out['the source is gone'] = await read('b.md')
  out['a rename to a new name'] = await said(() => fs.rename(at('a.md'), at('f.md')))
  out['the new name holds its text'] = await read('f.md')
  await fs.rename(at('f.md'), at('a.md'))
  out['a rename of a missing file'] = await said(() => fs.rename(at('b.md'), at('d.md')))
  out['a rename into a missing folder'] = await said(() => fs.rename(at('a.md'), at('none/a.md')))
  await fs.mkdir(at('deep/er'), { recursive: true })
  await fs.writeFile(at('deep/er/e.md'), 'inside')
  out['a folder made again'] = await said(async () => { await fs.mkdir(at('deep'), { recursive: true }) })
  out['what was in it stays'] = await read('deep/er/e.md')
  out['a folder lists its own files and folders'] = await list()
  out['a removal'] = await said(() => fs.rm(at('c.md')))
  out['a removal of a missing file'] = await said(() => fs.rm(at('c.md')))
  out['a removal of a missing file with force'] = await said(() => fs.rm(at('c.md'), { force: true }))
  out['the folder at the end'] = await list()
  return out
}

test('the files in memory answer as a real folder does, error codes too', async t => {
  const dir = await tempDir(t, 'memory-files-')
  assert.deepEqual(await play(memoryFiles(), join(dir, 'm')), await play(disk, join(dir, 'm')))
})

const marks = stats => `${stats.mtimeMs}|${stats.ctimeMs}|${stats.size}|${stats.ino}`

test('each write gives a file new stats, also for text of the same length', async () => {
  const fs = memoryFiles()
  await fs.mkdir('/m')
  await fs.writeFile('/m/a.md', 'one')
  const before = marks(await fs.stat('/m/a.md'))
  await fs.writeFile('/m/a.md', 'two')
  assert.notEqual(marks(await fs.stat('/m/a.md')), before, 'a write')
})

test('each rename gives a file new stats, also over one of the same length', async () => {
  const fs = memoryFiles()
  await fs.mkdir('/m')
  await fs.writeFile('/m/b.md', 'two')
  await fs.writeFile('/m/a.md', 'one')
  const was = [marks(await fs.stat('/m/a.md')), marks(await fs.stat('/m/b.md'))]
  await fs.rename('/m/b.md', '/m/a.md')
  assert.equal(was.includes(marks(await fs.stat('/m/a.md'))), false, 'a rename')
})
