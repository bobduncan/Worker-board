// Pictures the board may show: the ones in the folders named in config.json (`pictureRoots`, by default the
// project's picture folder). A chat or the backlog only gives a path; whether it may be shown is decided here, on the
// real file, so nothing outside those folders can be asked for through the board.

import { copyFile, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'

import { picturePath } from './asks.mjs'
import { DEMO_BYTES, demoPage } from './demo.mjs'
import { FEEDBACK_BYTES, FEEDBACK_FILE, roundPage } from './demoFeedback.mjs'
import { absentAs, again, writeAtomic } from './write.mjs'

/** An idea's reference picture in its folder (B156). */
const IDEA_REFERENCE = /^reference-[1-9]\.(png|jpg|webp)$/

const TYPES = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif' }
/** The most a picture may weigh to be shown (B676: the person's 17 MB demo picture did not open at 12 MB). */
export const PICTURE_BYTES = 32 * 1024 * 1024

/**
 * B354: the folders whose pictures the board shows: the settings' `pictureRoots`, and each kind of work's reference
 * folder (`kinds`), so a step's reference picture opens.
 */
export const shownRoots = config => [...(config.pictureRoots ?? []), ...(config.kinds ?? []).map(one => one.reference)]

/** The shown folders as a chat is told them: each once, and none that lies inside another (a picture folder holds its kinds' folders). */
export function shownFolders(config) {
  const roots = [...new Set(shownRoots(config))]
  return roots.filter(root => !roots.some(other => other !== root && root.startsWith(`${other}/`)))
}

/**
 * A real path inside the project's shown folder it claims to be in, also after links are followed. Or null. B354: a
 * shown folder may be deeper than the project's top (a kind's reference folder); the path stays inside the deepest one.
 */
/** T5.2 P3: `project` is the project folder (every stored path under it, today) or a home `{ root, abs }` whose `abs` places a stored path. */
const absOf = project => (typeof project === 'string' ? path => join(project, ...String(path).split('/')) : project.abs)
const rootOf = project => (typeof project === 'string' ? project : project.root)

async function inside(project, roots, path) {
  const shown = roots.filter(root => path === root || path.startsWith(`${root}/`)).sort((a, b) => b.length - a.length)[0]
  if (shown === undefined) return null
  try {
    const root = await realpath(absOf(project)(shown))
    const real = await realpath(absOf(project)(path))
    return real === root || real.toLowerCase().startsWith(`${root.toLowerCase()}${sep}`) ? real : null
  } catch {
    return null
  }
}

/** A picture's file name with no folder ("maps-lava.png"), as a chat writes it in a question's words. */
const BARE_NAME = /^[\w][\w .-]*\.(?:png|jpe?g|webp|gif)$/i

/**
 * The one picture of that file name in the shown folders (looked for a few levels deep), as a path from the project; null
 * when there is none, or more than one (a name that does not say which).
 */
async function pathOfName(project, roots, name) {
  const found = new Set()
  const walk = async (folder, depth) => {
    if (found.size > 1 || depth > 4) return
    let entries
    try {
      entries = await readdir(absOf(project)(folder), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries.slice(0, 2000)) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) await walk(`${folder}/${entry.name}`, depth + 1)
      else if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) found.add(`${folder}/${entry.name}`)
    }
  }
  for (const root of roots) await walk(root, 0)
  return found.size === 1 ? [...found][0] : null
}

/**
 * The file to send for a picture's path, with its type and size, or null when the board may not show it. A file name alone
 * ("maps-lava.png", as a chat writes it in a question) is the one picture of that name in the shown folders.
 */
export async function findPicture(project, roots, value) {
  const path = picturePath(value)
  if (path === null) {
    const named = typeof value === 'string' && BARE_NAME.test(value) ? await pathOfName(project, roots, value) : null
    return named === null ? null : findPicture(project, roots, named)
  }
  const file = await inside(project, roots, path)
  if (file === null) return null
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > PICTURE_BYTES) return null
    return { file, type: TYPES[path.split('.').pop().toLowerCase()], size: info.size }
  } catch {
    return null
  }
}

/**
 * B699: the goal demo a `demo.json` in a shown folder holds, with the person's rounds of feedback beside it (B860): null when no
 * such file is there; `{ why }` in plain words when it is there but cannot be drawn; else `{ file, base, feedback, changedAt }`: the demo's
 * real file, its whole page (src/demo.mjs demoPage), the content of its feedback.json (null before the first round) and when the
 * demo was last written (ms).
 */
export async function readDemo(project, roots, value) {
  if (typeof value !== 'string') return null
  const path = value.replace(/\\/g, '/')
  const parts = path.split('/')
  if (!/\.json$/i.test(path) || /[\0:*?"<>|]/.test(path) || parts.length < 2 || parts.some(part => part === '' || part === '.' || part === '..')) return null
  const file = await inside(project, roots, path)
  if (file === null) return null
  try {
    const info = await stat(file)
    if (!info.isFile()) return null
    if (info.size > DEMO_BYTES) return { why: `The demo list is over ${DEMO_BYTES / 1048576} MB.` }
    let list
    try { list = JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, '')) } catch { return { why: 'The demo list is not valid JSON.' } }
    let base
    try { base = demoPage(list, parts.slice(0, -1).join('/')) } catch (error) { return { why: error.message } }
    // T17.1: `changedAt`, when the demo was last written (ms): the round after a Send is being made until it was written again.
    return { file, base, feedback: await readFeedback(file), changedAt: info.mtimeMs }
  } catch {
    return null
  }
}

/**
 * The feedback.json beside a demo file: its content, or null for none (or one that is not JSON: the rounds start over only on the next
 * Send). B1707 (chat 1's review): a Send writes it back, so only a file that is not there (too large, or not JSON) is none; any other
 * error (tried again first) throws, and the demo cannot be read until it can, so the person's earlier rounds are never written over.
 */
export async function readFeedback(demoFile, fs = { stat, readFile }) {
  const file = join(dirname(demoFile), FEEDBACK_FILE)
  const info = await again(() => fs.stat(file)).catch(absentAs(null))
  if (info === null || info.size > FEEDBACK_BYTES) return null
  const text = await again(() => fs.readFile(file, 'utf8')).catch(absentAs(null))
  if (text === null) return null
  try {
    return JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    return null
  }
}

/**
 * Writes the feedback.json beside a demo file, whole or not at all. B1707: through writeAtomic, as everything else the person
 * writes (flushed, its rename tried again while a reader holds the file; before, one refused rename lost the person's answers).
 * `fs`: a test's.
 */
export async function writeFeedback(demoFile, content, fs = undefined) {
  await writeAtomic(join(dirname(demoFile), FEEDBACK_FILE), `${JSON.stringify(content, null, 2)}\n`, fs)
}

/**
 * B699: the page of a demo for the person: the round they answer now (src/demoFeedback.mjs roundPage). Same answers as `readDemo`, else
 * `{ page }`. T20.1: `options.of(goal, path)` gives the rows being reworked and the kept looks of that recap (`{ rework, looks }`), or null.
 */
export async function findDemo(project, roots, value, options = {}) {
  const found = await readDemo(project, roots, value)
  if (found === null || found.why !== undefined) return found
  const store = typeof options.of === 'function' ? options.of(found.base.goal, value) : null
  return { page: roundPage(found.base, found.feedback, { changedAt: found.changedAt, rework: store?.rework, looks: store?.looks }) }
}

/** The size of a picture in a shown folder that is too big to show, or null (B676: the popup says so, never an empty window). */
export async function pictureTooBig(project, roots, value) {
  const path = picturePath(value)
  if (path === null) return null
  const file = await inside(project, roots, path)
  if (file === null) return null
  try {
    const info = await stat(file)
    return info.isFile() && info.size > PICTURE_BYTES ? info.size : null
  } catch {
    return null
  }
}

/**
 * Why the board cannot show a picture a chat names, or null when it can: 'outside' when the path lies in none of the
 * shown folders (or is no picture's path), 'missing' when it lies in one but no such picture is there (2026-10-24:
 * Worker 1's ask linked a picture in its worktree, and the person met a link that opened nothing).
 */
export async function pictureProblem(project, roots, value) {
  const path = picturePath(value)
  if (path === null) return 'outside'
  if ((await findPicture(project, roots, path)) !== null) return null
  return roots.some(root => path === root || path.startsWith(`${root}/`)) ? 'missing' : 'outside'
}

/**
 * A picture a chat named outside the shown folders, copied into the settings' picture folder under `<subject>/`, so the
 * person can open it (2026-10-24: Q311, filed from a chat's For you block, named one in a worktree). Only a picture
 * inside the project's folder is copied; the copy's path, or null.
 */
export async function adoptPicture(project, folder, subject, value, from = project) {
  const path = picturePath(value)
  if (path === null || typeof folder !== 'string' || !/^[\w.-]+$/.test(subject)) return null
  try {
    // T5.2 A6a: `from` is where the chat's path is read (the project, or with the data moved the chat home: a worker's worktree).
    const top = await realpath(rootOf(from))
    const real = await realpath(absOf(from)(path))
    if (!real.toLowerCase().startsWith(`${top.toLowerCase()}${sep}`)) return null
    const info = await stat(real)
    if (!info.isFile() || info.size > PICTURE_BYTES) return null
    const to = `${folder}/${subject}/${path.split('/').pop()}`
    await mkdir(absOf(project)(`${folder}/${subject}`), { recursive: true })
    await copyFile(real, absOf(project)(to))
    return to
  } catch {
    return null
  }
}

/** A folder's path as the backlog writes it ("pictures/red-mage"), cleaned, or null. */
function folderPath(value) {
  if (typeof value !== 'string' || /[\0:*?"<>|]/.test(value)) return null
  const parts = value.replace(/\\/g, '/').replace(/[/.]+$/, '').split('/')
  return parts.some(part => part === '' || part === '.' || part === '..') ? null : parts.join('/')
}

/**
 * The pictures a backlog step points to: the picture itself, or the newest pictures in the folder it names.
 * Paths are relative to the project, as `findPicture` takes them.
 */
export async function listPictures(project, roots, value, most = 6) {
  const single = picturePath(value)
  if (single !== null) return (await findPicture(project, roots, single)) === null ? [] : [single]
  const folder = folderPath(value)
  if (folder === null) return []
  const real = await inside(project, roots, folder)
  if (real === null) return []
  try {
    const names = (await readdir(real, { withFileTypes: true }))
      .filter(entry => entry.isFile() && picturePath(`${folder}/${entry.name}`) !== null)
      // B156: an idea's reference pictures are the person's own input, not what was made from it.
      .filter(entry => !(/^[\w-][\w.-]*\/ideas\//.test(folder) && IDEA_REFERENCE.test(entry.name)))
      .map(entry => entry.name)
    const dated = await Promise.all(names.slice(0, 200).map(async name => ({ name, at: (await stat(join(real, name))).mtimeMs })))
    return dated.sort((a, b) => b.at - a.at).slice(0, most).map(({ name }) => `${folder}/${name}`)
  } catch {
    return []
  }
}

/** The paths into the shown folders that a text mentions, as the backlog does: "(pictures in pictures/red-mage)". */
export function mentionedPaths(text, roots) {
  const found = []
  for (const root of roots) {
    const pattern = new RegExp(`(?:^|[\\s("'])(${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[\\w./-]+)`, 'g')
    for (const match of text.matchAll(pattern)) {
      const path = match[1].replace(/[/.]+$/, '')
      if (!found.includes(path)) found.push(path)
    }
  }
  return found
}
