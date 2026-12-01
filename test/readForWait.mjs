// B1655: reading a board's data file inside a test's wait (`until`). Such a file can be missing for a while: the board
// writes it only once it did that work (data/task-times.json at the end of its first look's measuring, a few seconds or
// more after its start, later on a busy PC). A missing file means "not yet": the wait reads it again. It is never missing
// while it is replaced: the board writes the new text beside it and renames it over the old one (src/write.mjs,
// writeUnflushed), and B1655's probe of 1,000+ replacements read no ENOENT. So only ENOENT is "not yet" (absentAs); any
// other error (broken JSON, a folder in its place, a file Windows holds) fails the wait at once, as it is a real fault.

import { readFile } from 'node:fs/promises'

import { absentAs } from '../src/write.mjs'

/** The JSON in `file`, or undefined while the file is not there. */
export async function readJsonForWait(file) {
  const text = await readFile(file, 'utf8').catch(absentAs(undefined))
  return text === undefined ? undefined : JSON.parse(text)
}

/** The text of `file`, or '' while the file is not there (a log the board appends to). */
export const readTextForWait = file => readFile(file, 'utf8').catch(absentAs(''))
