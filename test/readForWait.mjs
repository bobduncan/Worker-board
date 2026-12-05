// B1655: reading a board's data file inside a test's wait (`until`). Such a file can be missing for a while: the board
// writes it only once it did that work (data/task-times.json at the end of its first look's measuring, a few seconds or
// more after its start, later on a busy PC). A missing file means "not yet" (absentAs): the wait reads it again. It is
// not missing while it is replaced: the board writes the new text beside it and renames it over the old one
// (src/write.mjs, writeUnflushed). A read that falls exactly on that rename, or on a virus scanner holding the file, can
// meet EPERM, EBUSY or EACCES for a moment on Windows: it is tried again as the board's own readers do (again, about
// 0.4 s), and a file held for longer fails. Any other error (broken JSON, a folder in its place) fails the wait at once,
// as it is a real fault.

import { readFile, stat } from 'node:fs/promises'

import { absentAs, again } from '../src/write.mjs'

/** The JSON in `file`, or undefined while the file is not there. `read` is for the tests of this helper. */
export async function readJsonForWait(file, read = readFile) {
  const text = await again(() => read(file, 'utf8')).catch(absentAs(undefined))
  return text === undefined ? undefined : JSON.parse(text)
}

/** The text of `file`, or '' while the file is not there (a log the board appends to). */
export const readTextForWait = (file, read = readFile) => again(() => read(file, 'utf8')).catch(absentAs(''))

/** B1674: when `file` was last written (ms), by the same rule: -Infinity while it is not there. `look` is for the tests. */
export const writtenAtForWait = (file, look = stat) => again(() => look(file)).then(found => found.mtimeMs, absentAs(-Infinity))
