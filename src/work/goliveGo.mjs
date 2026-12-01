// Chat 1's go, kept on the board (its core review of the combo of P3, F74 and P1, 2026-11-30, part B): a reviewed board branch is
// landed by the go-live line only once chat 1 has recorded its go for that branch at a head (`node tools/go.mjs <branch> <head> --by
// "chat 1"`, src/work/goliveGo.mjs `withGo`), and the go may be taken back (`--withdraw`). An item put in the line without a go is
// not held (a go is no hold): it waits, says "waits for chat 1's go on <head>"; the runner lets it go on by itself once a go covers its head (that head, or
// that head plus clean merges of main: goliveRunner.mjs `goCoverage`), so approved changes start on their own, in order, without
// anyone's message. The head is the one ORIGIN has for the branch (the one fact: the look reads it; a new push needs a go on it). Workers never record a go (roles/worker.md). The gos live in `<data>/golive-gos.json`:
//   { "gos": [{ "branch", "head", "by", "at", "step", "withdrawn": null | { "by", "at" } }] }
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

import { moveInPlace } from '../write.mjs'

const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()
const HEAD = /^[0-9a-f]{7,40}$/
const pad = n => String(n).padStart(2, '0')

/** The file of the gos, beside the line's. */
export const goFileOf = dataDir => join(dataDir, 'golive-gos.json')

const goOf = raw => {
  if (raw === null || typeof raw !== 'object' || text(raw.branch) === '' || !HEAD.test(lower(raw.head))) return null
  const withdrawn = raw.withdrawn !== null && typeof raw.withdrawn === 'object' ? { by: text(raw.withdrawn.by) || 'unknown', at: Number.isFinite(raw.withdrawn.at) ? raw.withdrawn.at : null } : null
  return { branch: text(raw.branch), head: lower(raw.head), by: text(raw.by) || 'unknown', at: Number.isFinite(raw.at) ? raw.at : null, step: /^B\d+$/.test(text(raw.step)) ? text(raw.step) : null, withdrawn }
}

/** The gos as the file holds them; a torn or missing file is none. */
export function parseGos(words) {
  let raw = null
  try {
    raw = JSON.parse(String(words ?? '').replace(/^﻿/, ''))
  } catch {
    raw = null
  }
  return { gos: Array.isArray(raw?.gos) ? raw.gos.map(goOf).filter(one => one !== null) : [] }
}
export const EMPTY_GOS = Object.freeze({ gos: [] })

/** A go recorded: for the branch at the head, by whom and when (ms), for a step when named; the same branch and head again replaces the older. */
export function withGo(gos, { branch, head, by, at, step = null }) {
  const one = goOf({ branch, head, by, at, step, withdrawn: null })
  if (one === null) throw new Error(`a go names a branch and a head of 7 to 40 hex characters: got "${branch}" at "${head}"`)
  return { gos: [...gos.gos.filter(kept => !(lower(kept.branch) === lower(one.branch) && kept.head === one.head)), one] }
}

/**
 * The go for the branch at the head taken back (review 4, 2026-12-01: a withdrawal takes back EVERY standing go of the branch, so an
 * older go never brings a refused head back): `{ gos, found }`, `found` false when no standing go of the branch is at that head.
 */
export function withWithdrawn(gos, { branch, head, by, at }) {
  const standing = gos.gos.filter(one => lower(one.branch) === lower(branch) && one.withdrawn === null)
  const found = standing.some(one => one.head.startsWith(lower(head)))
  if (!found) return { gos, found }
  const back = { by: text(by) || 'unknown', at: Number.isFinite(at) ? at : null }
  return { gos: { gos: gos.gos.map(one => (standing.includes(one) ? { ...one, withdrawn: back } : one)) }, found }
}

/** The branch's records, newest decision first: by `at`, then the later record in the file. */
const newestFirst = (gos, branch) => gos.gos.map((one, index) => ({ one, index })).filter(({ one }) => lower(one.branch) === lower(branch))
  .sort((a, b) => ((b.one.at ?? 0) - (a.one.at ?? 0)) || (b.index - a.index)).map(({ one }) => one)
/**
 * The go that stands for the branch, or null: the NEWEST decision for the branch decides (review 4): a go that stands, or none when the
 * newest record is taken back, whatever its head; an older go never counts once a newer one was recorded or taken back.
 */
export const goFor = (gos, branch) => {
  const newest = newestFirst(gos, branch)[0] ?? null
  return newest !== null && newest.withdrawn === null ? newest : null
}
/** The gos of the branch taken back after the go `go` was recorded (review 4: a head whose later go was taken back is refused). */
export const takenBackAfter = (gos, branch, go) => gos.gos.filter(one => lower(one.branch) === lower(branch) && one.withdrawn !== null && Number.isFinite(one.withdrawn.at) && one.withdrawn.at > (go?.at ?? -Infinity))
/** The go for the branch at exactly that head (taken back or not), or null. */
export const goAt = (gos, branch, head) => gos.gos.find(one => lower(one.branch) === lower(branch) && one.head === lower(head)) ?? null

export const readGos = async file => parseGos(await readFile(file, 'utf8').catch(() => ''))
/**
 * Review 7: the read the tool records by: `{ gos }`, with `{ gos: EMPTY_GOS }` for a MISSING file alone; a torn file (no JSON, or not
 * the gos' shape) or one that cannot be read now (busy, or any other error) is `{ error }`, so a go is never recorded over what was lost.
 */
export async function readGosStrict(file) {
  let words
  try {
    words = await readFile(file, 'utf8')
  } catch (error) {
    return error?.code === 'ENOENT' ? { gos: { gos: [] } } : { error: `golive-gos.json could not be read now (${error?.code ?? error?.message ?? 'unknown'})` }
  }
  let raw = null
  try {
    raw = JSON.parse(String(words).replace(/^\ufeff/, ''))
  } catch {
    return { error: 'golive-gos.json is torn (no JSON): nothing was changed; fix the file by hand' }
  }
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.gos)) return { error: 'golive-gos.json is not the gos\' shape: nothing was changed; fix the file by hand' }
  return { gos: parseGos(words) }
}
/** The file written whole, beside itself first, so a reader never sees half of it; the rename tried again while Windows holds the file. */
export async function writeGos(file, gos) {
  if (typeof file !== 'string' || file === '') throw new Error('writeGos needs the gos file\'s path')
  const beside = `${file}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(beside, `${JSON.stringify({ gos: gos.gos }, null, 2)}\n`)
    await moveInPlace(beside, file)
  } catch (error) {
    await rm(beside, { force: true }).catch(() => {})
    throw error
  }
}

const clockOf = at => (Number.isFinite(at) ? `${pad(new Date(at).getHours())}:${pad(new Date(at).getMinutes())}` : 'a time not known')
/** The History words of an item that waits for chat 1's go on its head. */
export const waitsGoWords = head => `waits for chat 1's go on ${lower(head).slice(0, 8)}`
/** The History words of the go that lets an item go on (the go's head, who recorded it and when), and of the head it now covers when that differs. */
export const goWords = (go, head = go.head) => `chat 1's go on ${go.head.slice(0, 8)}${lower(head) !== go.head ? ` covers ${lower(head).slice(0, 8)} (clean merges of main)` : ''}, recorded ${clockOf(go.at)} by ${go.by}`
/** The History words of a go taken back. */
export const goBackWords = go => `chat 1 took the go on ${go.head.slice(0, 8)} back (${go.withdrawn?.by ?? 'unknown'}, ${clockOf(go.withdrawn?.at)})`
