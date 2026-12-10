// B1714, B1715: what the tests of the readers of a step's History share: a History line, a step, and every kind of line with a chat's free
// words in it (a checkpoint, a plan, a wait, a hold, a block, Touches, a check line that quotes, the why of a move), each phrase alone, at
// the start, in the middle and at the end. Made-up names only.

import { parseItem, valueOf } from '../../src/work/item.mjs'
import { stamp } from '../../src/work/migrate.mjs'

export const MIN = 60_000
export const NOW = new Date(2026, 11, 9, 12, 0).getTime()
export const ago = minutes => NOW - minutes * MIN
export const line = (minutes, who, words) => `- ${stamp(ago(minutes))} ${who}: ${words}`
export const item = (head, sections = {}) => parseItem(`${Object.entries(head).map(([key, value]) => `${key}: ${value}`).join('\n')}\n${Object.entries(sections).map(([name, lines]) => `\n## ${name}\n${lines.join('\n')}\n`).join('')}`)
export const step = (id, state, more = {}, history = []) => item({ Id: id, Kind: 'step', Title: `Step ${id}`, State: state, Since: stamp(ago(300)), ...more }, { History: history })
export const mapOf = (...all) => new Map(all.map(one => [valueOf(one, 'Id'), one]))

/** Every kind of line with free words in it, as the board writes them for a chat (api.mjs), and a check line that quotes. */
export const KINDS = [
  ['a checkpoint with a commit', text => `checkpoint 1a2b3c4d · ${text}`],
  ['a checkpoint with none', text => `checkpoint none · ${text}`],
  ['a step of a plan', text => `step 2/4, ${text}, about 30 min left`],
  ['a new plan', text => `a new plan, ${text}`],
  ['a wait on a chat', text => `waits on Lead · ${text}`],
  ['a wait that is over', text => `no longer waits on Lead (${text}, since 2026-12-09 11:00)`],
  ['a hold', text => `held: waits for ${text}`],
  ['a hold that is over', text => `no longer waits for: ${text}`],
  ['a block', text => `blocked by B9 (${text})`],
  ['Touches', text => `Touches corrected: "a" → "${text}"`],
  ['a check line that quotes', text => `check passed with warnings: merged | warnings: ${text}`],
  ['the why of a move', text => `in progress → waiting on you (${text})`],
]
/** A phrase alone, at the start, in the middle and at the end of the free words. */
export const placed = phrase => [phrase, `${phrase} (the last part)`, `${phrase}, then wait`, `mend it, ${phrase}, then wait`, `mend it ${phrase} then wait`, `mend it: ${phrase}`, `mend it ${phrase}`]
/** Every free line with these phrases, `minutes` ago, by `who`: `{ kind, line }`. `skip`: kinds left out (a reader's own kind of line). */
export const freeLines = (phrases, minutes, who = 'Digger', skip = []) => KINDS.filter(([kind]) => !skip.includes(kind))
  .flatMap(([kind, words]) => phrases.flatMap(placed).map(text => ({ kind, line: line(minutes, who, words(text)) })))
