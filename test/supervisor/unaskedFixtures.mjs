// B1722: the made-up store of test/supervisor/unaskedWord.test.mjs (B1669), with the ids as arguments so two steps can wait at once, and a
// world that runs the board's real self-check and watch rules over time on a made-up clock. Made-up names. Not a test file.

import * as files from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { workWords } from '../../src/say.mjs'
import { fileStore } from '../../src/store.mjs'
import { closeWordsIn, syncRunner } from '../../src/supervisor/loop.mjs'
import { REPAIR_RULES } from '../../src/supervisor/rules/repair.mjs'
import { WATCH_RULES } from '../../src/supervisor/rules/watch.mjs'
import { buildView } from '../../src/supervisor/view.mjs'
import { sendOnce } from '../../src/work/deliver.mjs'
import { stamp } from '../../src/work/migrate.mjs'
import { ANSWERED_WHY, UNASKED_WHY } from '../../src/work/resultCheck.mjs'
import { share } from '../../src/work/store.mjs'

share.ms = 0
const { mkdtemp, rm } = files

export const MIN = 60_000
export const HOUR = 60 * MIN
export const KEEP = { messageMs: 10 * MIN, answerMs: 48 * HOUR }
export const T0 = new Date(2026, 10, 9, 16, 10).getTime()
export const PARTNER = { name: 'Partner', state: 'free', isRunning: true }
export const at = ms => stamp(ms)

export const item = (head, sections = {}) => ({ head: new Map(Object.entries(head)), sections: new Map(Object.entries(sections)) })
export const itemsOf = (...all) => new Map(all.map(one => [one.head.get('Id'), one]))

/** A step in review whose check at `checkAt` waits for the person on one ask point, naming `named`. */
export const step = (checkAt = T0, { named = '', state = 'review', id = 'B7' } = {}) => item(
  { Id: id, Kind: 'step', Title: 'Light the garden lamps', State: state, Owner: 'Digger', Goal: 'G1', Since: at(T0 - HOUR) },
  {
    'What we build': ['- a lamp at every bench'],
    History: [
      `- ${at(T0 - HOUR)} Digger: in progress → review`,
      `- ${at(T0 - HOUR)} server: check passed: work in garden; branch gone; worktree gone; result named`,
      `- ${at(checkAt)} Planter: result check waits for you: 1 of 2 points pass; 1 for you to judge`,
    ],
    Checked: ['Evidence: none', '- pass: a lamp at every bench', `- ask: the light is warm${named}`],
  },
)
export const qa = (why, made = T0 - 5 * MIN, { id = 'B8', checks = 'B7' } = {}) => item(
  { Id: id, Kind: 'step', Title: `Quality Assurance: ${checks} Light the garden lamps`, State: 'done', Checks: checks, 'Not by': 'Digger', Since: at(made) },
  { Context: ['  Built by: Digger', `  Why: ${why}`] },
)
export const ask = (id, state, since, of = 'B7') => item({ Id: id, Kind: 'ask', Title: 'Is the light warm?', State: state, Of: of, Asks: 'look', Since: at(since), Filed: String(since) })

/** The two kinds of wait, each with when its first word is due and when its wait began. */
export const KINDS = [
  { name: 'its checker filed no ask point', items: () => itemsOf(step(), qa(UNASKED_WHY)), due: T0 + 31 * MIN, since: T0 + 30 * MIN, answered: false },
  { name: 'its checker left an answered ask', items: () => itemsOf(step(T0, { named: ' (Q5)' }), qa(ANSWERED_WHY), ask('Q5', 'answered', T0 - 20 * MIN)), due: T0 + MIN, since: T0, answered: true },
]

/**
 * A world on a folder of its own: the outbox on disk (`restart` reads it anew), the delivery's `wake` as the server sends it, and the
 * board's self-check and watch rules (`look`) as the loop runs them, with the loop's `noted` kept like sync.json.
 */
export async function world(t, items) {
  const dir = await mkdtemp(join(tmpdir(), 'unasked-stuck-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  await files.mkdir(join(dir, 'work'), { recursive: true })
  let outbox = await fileStore(join(dir, 'data'), T0)
  let made = 0
  let kept = []
  const self = {
    items,
    clock: T0,
    notes: [],
    noteFails: 0,
    get outbox() { return outbox },
    words: () => outbox.outbox().filter(one => /^unasked /.test(one.syncKey ?? '')).map(one => [one.syncKey, one.state]),
    send: (key, now, { chat = 'Partner', id = 'B7', text = 'file or name its ask' } = {}) => sendOnce({
      dir: join(dir, 'work'), key: `sync ${key}`, words: { ...workWords(chat, id, text), kind: 'sync', syncKey: key }, outbox, state: {}, now, maxChars: 2000, newId: () => `m${++made}`, keep: KEEP,
    }),
    take: async now => (await outbox.take('Partner', now, KEEP)).map(one => one.syncKey),
    typed: (id, now) => outbox.settle('Partner', { typed: [id] }, now),
    drop: (id, now) => outbox.update(id, { state: 'dropped', why: 'the sync check decides anew after 30 min', closedAt: now }),
    restart: async now => { outbox = await fileStore(join(dir, 'data'), now) },
    /** The board started anew: its runner is made again over the same outbox and the same `noted` file. */
    newRunner: () => {
      self.runner = syncRunner({
        state: async () => ({ chats: [{ name: 'Digger', isMain: false, isLeftover: false, state: 'free', isRunning: true }], advisor: self.partner, hasPartner: true, chatPrefix: '', limits: {}, pause: self.pause, gaps: self.gaps, today: [] }),
        items: async () => self.items, outbox: () => outbox.outbox(), refused: () => [],
        apply: async body => {
          if (body.action !== 'note' || body.to !== 'main') return { ok: true }
          if (self.noteFails > 0) { self.noteFails -= 1; return { ok: false, why: 'the store is busy' } }
          for (const line of body.text.slice(1)) self.notes.push({ at: self.clock, text: line })
          return { ok: true }
        },
        closeWords: (ids, why) => closeWordsIn(outbox, ids, why, self.clock),
        wake: one => self.send(one.key, self.clock, { chat: one.chat, id: one.id, text: one.text }),
        noted: { load: async () => kept, save: async value => { kept = value } }, now: () => self.clock,
      }, REPAIR_RULES, WATCH_RULES)
    },
    partner: PARTNER,
    pause: null,
    gaps: [],
    /** A look of the board's rules at `now`: the incidents of unasked-stuck it found (key, text, evidence). */
    look: async (now, more = {}) => {
      self.clock = now
      Object.assign(self, more)
      const answer = await self.runner.run()
      self.answer = answer
      return answer.findings.filter(one => one.rule === 'unasked-stuck')
    },
    /** The state of the world as the health summary reads it. */
    view: now => buildView({ state: { chats: [{ name: 'Digger', isMain: false, isLeftover: false, state: 'free', isRunning: true }], advisor: self.partner, hasPartner: true, today: [], limits: {}, pause: self.pause, gaps: self.gaps, chatPrefix: '' }, items: self.items, outbox: outbox.outbox(), settings: {}, now }),
  }
  self.newRunner()
  return self
}
