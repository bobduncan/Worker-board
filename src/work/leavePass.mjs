// B1619 (chat 1's review, finding 11): the board's side of "Finish its task, then remove", lifted out of server.mjs so it is tested with
// its inputs: the leave pass (end a mark on positive evidence, file the remove word once due) and the person's Undo (close the leave's
// words first). The rules themselves are leaving.mjs's; the server gives its own say, work API, outbox, loop lock and clock.

import { atRest } from '../hands.mjs'
import { fileDue, hasLeft, isVoided, markOf } from './leaving.mjs'
import { isHolding } from './pause.mjs'

const isLeaveWordOf = (word, chat) => word?.command === 'remove' && word.about === chat && word.leave === true

/**
 * One leave pass. `read` the store as read now (its `leaving` and `items`), `state` the board's state (its chats, pause, limits, main),
 * `sent()` the outbox as it stands, `say(body)` the board's own say of a word (sayNow, isOnce), `work(body)` the work API as the board,
 * `close(id, why)` the outbox's close, `ownsLoops()` whether this board runs the loops. For each mark: ended (work `leave-end`) when its
 * worker has left or its name is another chat's now; else its remove word filed when due (leaving.mjs `fileDue`), the loop lock asked
 * again right before; `leave-filed` once the word is on file, and a word filed for a mark that ended meanwhile is closed again.
 * Returns what it did, `{ ended, filed }`.
 */
export async function leavePass({ read, state, sent, now, startedAt, unknownAfterMs, ownsLoops, say, work, close, recaps = null, log = () => {} }) {
  const done = { ended: [], filed: [] }
  if ((read?.leaving?.broken ?? null) !== null) return done
  const prefix = state.chatPrefix ?? ''
  const main = state.workers?.main ?? null
  for (const mark of read?.leaving?.marks ?? []) {
    const lane = (state.chats ?? []).find(one => !one.isLeftover && !one.isMain && markOf([mark], one.name, prefix) !== null)
    const ended = hasLeft(mark, lane, sent(), prefix) ? 'it has left' : isVoided(mark, lane, read.items, prefix) ? `${mark.chat} is now another chat` : null
    if (ended !== null) {
      const answer = await work({ action: 'leave-end', chat: mark.chat, why: ended })
      if (answer?.ok === true) {
        done.ended.push(mark.chat)
        log(`B1619: ${mark.chat} is no longer marked to leave (${ended}).`)
      }
      continue
    }
    if (lane === undefined || main === null) continue
    const holding = isHolding(state.pause) || state.limitFull === true
    const due = fileDue(mark, lane, { items: read.items, sent: sent(), now, startedAt, holding, rest: atRest(lane, now, unknownAfterMs), prefix, recaps })
    if (!due.file) continue
    // Two boards: only the one that runs the loops files it, asked again right before the word.
    if (!(await ownsLoops())) return done
    const said = await say({ to: main, command: 'remove', chat: lane.name, sure: true, leave: { lastStep: mark.lastStep, origin: mark.origin, why: due.why } })
    if (said?.ok !== true || typeof said.message?.id !== 'string') continue
    const filed = await work({ action: 'leave-filed', chat: mark.chat, word: said.message.id })
    // The mark ended meanwhile (an Undo between the read and the word): the word is closed again while it still waits.
    if (filed?.ok === true && filed.result?.changed === false) {
      await close(said.message.id, `kept by Undo: ${lane.name} stays`)
      log(`B1619: the remove word for ${lane.name} was closed again: its mark had ended.`)
      continue
    }
    done.filed.push(lane.name)
    log(`B1619: the remove word for ${lane.name} is filed (${said.message.id}): ${due.why}.`)
  }
  return done
}

/**
 * The person's Undo. Every leave word about `chat` still waiting, or failed and waiting for its retry (no `retriedAs`), is closed first
 * (`close(id, why)`, true when it applied); one a hand or the main chat holds (taken) refuses the Undo: "being removed now". The mark
 * ends (`undo()`, the work API's leave-undo) only when every close went through; else 409 "try again" and the mark stays.
 */
export async function leaveUndo({ chat, outbox, close, undo, changed = () => {} }) {
  const words = (outbox ?? []).filter(word => isLeaveWordOf(word, chat))
  if (words.some(word => word.state === 'taken')) return { ok: false, status: 409, why: `${chat} is being removed now: its remove is under way.` }
  const open = words.filter(word => word.state === 'waiting' || (word.state === 'failed' && word.retriedAs === undefined))
  for (const word of open) {
    if (!(await close(word.id, `kept by Undo: ${chat} stays`))) return { ok: false, status: 409, why: `${chat}: its remove word could not be closed: try again.` }
  }
  if (open.length > 0) changed()
  return undo()
}
