// The ideas of the Design tab and their versions, kept in `data/ideas.json`: there again after a restart of the
// board. The file holds what the person typed for an idea and where its pictures are, nothing from a chat.

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { ideasFolder, shortName } from './design.mjs'
import { moveInPlace, writeAtomic } from './write.mjs'

// B198: an idea's folder and an uploaded reference lie in the ideas folder of a plain picture folder of the project:
// the one the settings name now, or the one an earlier idea was kept in, so every idea saved so far stays readable.
const REFERENCE = /^[\w-][\w.-]*\/ideas\/_references\/[a-f0-9]{16}\.(png|jpg|webp)$/
const FOLDER = /^[\w-][\w.-]*\/ideas\/[a-z0-9][a-z0-9-]{0,40}$/
/** B156: a reference picture that lies in the idea's own folder, under the plain name it was given there. */
const OWN_REFERENCE = /^reference-[1-9]\.(png|jpg|webp)$/
const isOwnReference = (folder, path) => path.startsWith(`${folder}/`) && OWN_REFERENCE.test(path.slice(folder.length + 1))

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** The ideas a file's text holds; a broken file holds none. A picture still "being made" was cut off by a restart. */
export function parseIdeas(text, why = 'The board was started anew while this picture was being made.') {
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    return []
  }
  if (!isRecord(raw) || !Array.isArray(raw.ideas)) return []
  // The file is the board's own, but what it names reaches paths: an idea's folder is one folder under the ideas
  // folder, a version's picture is its own file in it, and a reference is one the upload named.
  return raw.ideas
    .filter(idea => isRecord(idea) && typeof idea.id === 'string' && typeof idea.name === 'string' && typeof idea.text === 'string'
      && typeof idea.kind === 'string' && typeof idea.folder === 'string' && FOLDER.test(idea.folder) && Array.isArray(idea.versions))
    .map(idea => ({
      ...idea,
      createdAt: Number.isFinite(idea.createdAt) ? idea.createdAt : 0,
      references: (Array.isArray(idea.references) ? idea.references : [])
        .filter(path => typeof path === 'string' && (REFERENCE.test(path) || isOwnReference(idea.folder, path))),
      agreed: Number.isInteger(idea.agreed) ? idea.agreed : null,
      sent: isRecord(idea.sent) ? idea.sent : null,
      droppedAt: Number.isFinite(idea.droppedAt) ? idea.droppedAt : null,
      versions: idea.versions.filter(version => isRecord(version) && Number.isInteger(version.n) && version.n >= 1).map(version => {
        if (version.state === 'making') return { ...version, state: 'failed', picture: null, why }
        const isOwn = version.picture === `${idea.folder}/v${version.n}.png`
        return version.state === 'done' && isOwn ? version : { ...version, state: 'failed', picture: null, why: version.why ?? 'Its picture is not there.' }
      }),
    }))
}

/**
 * The ideas, with the changes the Design tab makes to them. `write(text)` keeps the file; every change is written
 * before it is answered, one write after the other.
 */
export function ideasOver(ideas, write = async () => {}, { pictures = null } = {}) {
  let saving = Promise.resolve()
  const save = () => {
    const text = `${JSON.stringify({ ideas }, null, 1)}\n`
    saving = saving.then(() => write(text), () => write(text))
    return saving
  }
  const find = id => ideas.find(idea => idea.id === id)
  /** Saves a version that is about to be made. One that cannot be kept is not left "being made" for ever. */
  const keep = async version => {
    try {
      await save()
    } catch (error) {
      Object.assign(version, { state: 'failed', why: 'The idea could not be kept on this PC.' })
      throw error
    }
  }

  return {
    all: () => ideas,
    /**
     * A new idea with its first version being made. `taken` are folders that are there already, whoever made them.
     * `place(references, folder)` answers where the reference pictures are kept for the idea (B156: in its folder).
     */
    async add({ id, kind, text, references, now, taken = [], place = async paths => paths }) {
      const name = shortName(text, [...ideas.map(idea => idea.name), ...taken])
      // B198: a new idea goes into the ideas folder of the project's picture folder.
      if (typeof pictures !== 'string') throw new Error('The ideas know no picture folder to keep a new idea in.')
      const folder = `${ideasFolder(pictures)}/${name}`
      const kept = await place(references, folder).catch(() => references)
      const idea = {
        id, name, kind, text, createdAt: now, folder, references: kept,
        versions: [{ n: 1, at: now, change: null, from: null, state: 'making', picture: null, why: null, seconds: null }],
        agreed: null, sent: null, droppedAt: null,
      }
      ideas.push(idea)
      await keep(idea.versions[0])
      return idea
    },
    /** One more version of an idea, being made: a change to the version `from`, or the idea tried again. */
    async again(id, { change, from, now }) {
      const idea = find(id)
      const version = { n: Math.max(0, ...idea.versions.map(one => one.n)) + 1, at: now, change, from, state: 'making', picture: null, why: null, seconds: null }
      idea.versions.push(version)
      // A new version is looked at anew.
      idea.agreed = null
      await keep(version)
      return version
    },
    /** How the making of a version ended: with a picture, or with the reason it failed. */
    async finish(id, n, { picture = null, why = null, seconds = null }) {
      const version = find(id)?.versions.find(one => one.n === n)
      if (version === undefined || version.state !== 'making') return
      Object.assign(version, picture === null ? { state: 'failed', why } : { state: 'done', picture }, { seconds })
      await save()
    },
    async agree(id, n) {
      find(id).agreed = n
      await save()
    },
    async send(id, sent) {
      find(id).sent = sent
      await save()
    },
    async drop(id, now) {
      find(id).droppedAt = now
      await save()
    },
  }
}

/**
 * B156: moves the reference pictures an idea is made with from where the page put them into the idea's own folder,
 * as reference-1.png and so on, so they lie beside its pictures. `project` is the project's folder; a picture that
 * cannot be moved stays where it was.
 */
export async function placeReferences(project, paths, folder) {
  // T5.2 P3: `project` is the project folder, or a home `{ root, abs }` whose `abs` places a stored path.
  const abs = typeof project === 'string' ? path => join(project, ...path.split('/')) : project.abs
  const placed = []
  for (const [n, path] of paths.entries()) {
    const to = `${folder}/reference-${n + 1}${path.slice(path.lastIndexOf('.'))}`
    const target = abs(to)
    try {
      await mkdir(dirname(target), { recursive: true })
      await moveInPlace(abs(path), target)
      placed.push(to)
    } catch {
      placed.push(path)
    }
  }
  return placed
}

/**
 * The ideas over their file. The file is replaced whole, by way of a second file, so a write never leaves half of it.
 * B406: `kept`, the file as the board read it at its start (null: not there, or set aside when torn); without it the
 * file is read here. B1721: `unread`, why the start could not read it (held, too many open files): the ideas are then none, and
 * nothing is written over the file until `reread(kept)` gives them (the start's owed read, server.mjs): the person's older
 * ideas are never replaced by an empty list.
 */
export async function ideasFile(file, { pictures = null, kept, unread = null } = {}) {
  let text = ''
  if (kept !== undefined) text = kept === null ? '' : JSON.stringify(kept)
  else {
    try {
      text = await readFile(file, 'utf8')
    } catch {
      // No ideas yet.
    }
  }
  let owed = unread
  const ideas = parseIdeas(text)
  const over = ideasOver(ideas, async next => {
    if (owed !== null) throw Object.assign(new Error(`the ideas could not be read (${owed}): nothing is written over them until they are`), { code: 'EUNREAD' })
    await mkdir(dirname(file), { recursive: true })
    // B406: flushed beside and put in place, tried again while Windows holds the file.
    await writeAtomic(file, next)
  }, { pictures })
  // B1721 round 3: while the file is not read no change is made at all (not even in memory): the person's word is refused, never
  // kept to be written later over ideas this board does not know.
  const refusing = Object.fromEntries(Object.entries(over).map(([name, run]) => [name, name === 'all' ? run : async (...given) => {
    if (owed !== null) throw Object.assign(new Error(`the ideas could not be read (${owed}): nothing is written over them until they are`), { code: 'EUNREAD' })
    return run(...given)
  }]))
  return {
    ...refusing,
    /** B1721: why the file is not read yet, or null. */
    unread: () => owed,
    /**
     * B1721: the file as read at last (`kept`, as above): its ideas take the place of those known (none while it was owed), and writes go
     * again. Round 3 (chat 1's check, 3): never drops one of this process's own that is being made (a version `making`) or not on file.
     */
    reread(value) {
      const merged = new Map(parseIdeas(value === null ? '' : JSON.stringify(value)).map(idea => [idea.id, idea]))
      for (const own of ideas) if (!merged.has(own.id) || own.versions.some(version => version.state === 'making')) merged.set(own.id, own)
      ideas.splice(0, ideas.length, ...merged.values())
      owed = null
    },
  }
}
