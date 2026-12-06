// Files one fix step per red test file (from S9's board pass, which went with the separate full run on 2026-11-30). A caller says what
// is owed; this files it once. A file that an open step of the same kind names gets no second step, and what was filed is kept in a file
// of the caller's (`filed`), so a filing goes once, also after a stop in between.

import { readFileSync, renameSync, writeFileSync } from 'node:fs'

import { branchKey } from './branchKey.mjs'
import { bugPlace } from './bugs.mjs'

/** A filing begun and never finished (a stop in between), or one the work API refused, is tried again after this long. */
export const RETRY_MS = 60 * 60 * 1000

/** A JSON file's value, or `fallback` when it cannot be read. */
export function readJson(file, fallback = {}) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/** Writes a JSON file in one go (a reader never sees half of it). */
export function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`)
  renameSync(temp, file)
}

/**
 * The test files that an open step whose title matches `title` names: one that is not done or dropped, nor in a state of `closed`. Its
 * text must also hold each of `names` (the failed cases, as the new step would name them). B1670: with `live` (`{ landed, at }`: a Map of
 * each branch's newest landed go-live, and the time of the red), a step in review or done whose Branch landed after that time counts
 * as open too: its fix went live AFTER this red came (landed > at), so the red is from before the fix. A dropped step never does; a step with no
 * Branch, or whose Branch never landed, does not either. PURE.
 */
export function filesOfOpenSteps(stored, title, { names = [], closed = [], live = null } = {}) {
  const named = new Set()
  for (const item of stored?.items?.values?.() ?? []) {
    const head = item?.head
    if (!head || !title.test(head.get('Title') ?? '')) continue
    const state = head.get('State')
    const isLive = live !== null && ['review', 'done'].includes(state) && live.landed.get(branchKey(head.get('Branch'))) > live.at
    if (state === 'dropped' || (!isLive && ['done', ...closed].includes(state))) continue
    const text = [...(item.sections?.values?.() ?? [])].flat().join('\n')
    if (!names.every(name => text.includes(name))) continue
    for (const match of text.matchAll(/test\/[\w./-]+\.test\.mjs/g)) named.add(match[0])
  }
  return named
}

/**
 * Files what is owed: `owed` is a list of `{ key, files, step, covers }`, `key` what it is kept under in `filed`, `files` the red test files,
 * `covers` (when not given, any open step of the caller's kind) which open steps already say it, `{ title, names, closed }` as
 * filesOfOpenSteps takes them, and
 * `step(fresh)` the step (`{ title, text }`, text its lines, with each file's name) for those no open step names. `title` matches the
 * titles of the caller's steps; `by` says who filed it, the step's last line; `read()` is the work store; `make(call)` one work-API
 * action as the person; `say(line)` tells of a refusal.
 * A mark is written before the step is made, and the record is read again right before each write (a slow call never writes over a
 * newer one), so a filing goes once. One whose files all stand in an open step is done too (`covered`): an old red result must not
 * file a step once that one is closed. One the work API refused is tried again after RETRY_MS, as is one cut off by a stop; one whose
 * call throws is tried again at the next call (the throw goes on to the caller). Resolves to the ids of the steps made.
 */
export async function fileRedSteps({ owed, filed, title, by, read, make, now = Date.now(), say = () => {} }) {
  const ids = []
  for (const one of owed) {
    const kept = readJson(filed)[one.key]
    if (kept !== undefined && (kept.id !== undefined || kept.covered === true || now - Date.parse(kept.at) < RETRY_MS)) continue
    const stored = await read()
    const open = filesOfOpenSteps(stored, one.covers?.title ?? title, one.covers)
    const fresh = one.files.filter(file => !open.has(file))
    const place = bugPlace('board', stored?.items, stored?.activities)
    if (fresh.length === 0) writeJson(filed, { ...readJson(filed), [one.key]: { files: one.files, at: new Date(now).toISOString(), covered: true } })
    if (fresh.length === 0 || place.activity === null) continue
    const step = one.step(fresh)
    const mark = { files: fresh, at: new Date(now).toISOString() }
    writeJson(filed, { ...readJson(filed), [one.key]: { ...mark, pending: true } })
    let made = null
    try {
      made = await make({
        action: 'new', title: step.title, activity: place.activity, ...(place.goal === null ? {} : { goal: place.goal }), priority: 'fix',
        text: [...step.text, by],
      })
    } finally {
      const { [one.key]: _mark, ...rest } = readJson(filed)
      if (made === null) writeJson(filed, rest)
      else if (made.ok) {
        ids.push(made.result?.id ?? null)
        writeJson(filed, { ...rest, [one.key]: { ...mark, id: made.result?.id ?? null } })
      } else {
        const why = made.why ?? `status ${made.status}`
        writeJson(filed, { ...rest, [one.key]: { ...mark, refused: why } })
        say(`the work API refused the fix step "${step.title}": ${why}`)
      }
    }
  }
  return ids
}
