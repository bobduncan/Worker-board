// B1699: the file functions src/work/store.mjs calls, in memory, for tests whose subject is not the disk: readFile, writeFile
// (with the `wx` flag), rename, rm, mkdir, readdir and stat. No `open`, so src/write.mjs writes plainly. Every write and rename
// gives a file new stats (store.mjs keeps a parsed file while its stats are the same). test/memoryFiles.test.mjs holds it to
// what a real folder answers.

import { basename, dirname, resolve } from 'node:path'

const error = (code, path) => Object.assign(new Error(`${code}: ${path}`), { code })

export function memoryFiles() {
  /** Every file by its whole path: `{ text, mark }`, `mark` new with each write and rename. */
  const files = new Map()
  const folders = new Set()
  let writes = 0
  const put = (path, text, named) => {
    if (!folders.has(dirname(path))) throw error('ENOENT', named)
    writes += 1
    files.set(path, { text, mark: writes })
  }
  const one = path => {
    const found = files.get(resolve(path))
    if (found === undefined) throw error('ENOENT', path)
    return found
  }
  return {
    /** Without an encoding a Buffer, as the real one gives. */
    readFile: async (path, options) => {
      const { text } = one(path)
      return (typeof options === 'string' ? options : options?.encoding) ? text : Buffer.from(text)
    },
    writeFile: async (path, text, options) => {
      const at = resolve(path)
      if (options?.flag === 'wx' && files.has(at)) throw error('EEXIST', path)
      put(at, String(text), path)
    },
    rename: async (from, to) => {
      const was = one(from)
      put(resolve(to), was.text, to)
      if (resolve(from) !== resolve(to)) files.delete(resolve(from))
    },
    rm: async (path, options) => {
      if (!files.delete(resolve(path)) && options?.force !== true) throw error('ENOENT', path)
    },
    /** Always as with `recursive`: the folder and those above it. */
    mkdir: async path => {
      for (let at = resolve(path); !folders.has(at); at = dirname(at)) folders.add(at)
    },
    readdir: async path => {
      const dir = resolve(path)
      if (!folders.has(dir)) throw error('ENOENT', path)
      return [...files.keys(), ...folders].filter(one => one !== dir && dirname(one) === dir).map(one => basename(one)).sort()
    },
    stat: async path => {
      const { text, mark } = one(path)
      return { mtimeMs: mark, ctimeMs: mark, size: Buffer.byteLength(text), ino: mark }
    },
  }
}
