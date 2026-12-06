// B878 (X116: B821 waited for the person's verdict in G60's recap, the board read it as stuck, and nothing closed it): the goal
// recaps (goal demos, src/demo.mjs) whose parts name the steps they show, and where each part stands with the person. A step
// whose part waits for their verdict waits as planned (resultCheck.mjs `reviewWaitOf` kind 'recap'); their Approve closes it
// and their Send back names it to the partner (server.mjs `demoFeedbackNow`).
//
// The recaps are found in the picture folders, as roles/partner.md "The goal demo" places them: `<folder>/<goal id>/<any>/demo.json`
// (or `<folder>/<goal id>/demo.json`) for each open goal of the map, and every open goal's `Demo:` line that names a .json.

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

import { hasChanged, isPending, isTriedSince, makingOf, roundsOf, standOf } from './demoFeedback.mjs'
import { parseGoals } from './goals.mjs'
import { readDemo, shownFolders, shownRoots } from './pictures.mjs'
import { pictureHomeOf, resolveStored } from './projectPaths.mjs'
import { sinceMs } from './work/item.mjs'

/** The demo.json files of the open goals in the goal map's text: paths in the shown folders, each once. */
export async function recapFiles(config, goalsText) {
  if (typeof goalsText !== 'string' || typeof config?.project !== 'string') return []
  const open = parseGoals(goalsText).nodes.filter(node => node.state !== 'done')
  const ids = new Set(open.map(node => node.id.toLowerCase()))
  const names = async folder => (await readdir(resolveStored(config, folder), { withFileTypes: true }).catch(() => [])).filter(one => one.isDirectory()).map(one => one.name)
  const found = open.map(node => String(node.demo ?? '').split(' · ')[0].trim().replace(/\\/g, '/')).filter(path => /\.json$/i.test(path))
  for (const folder of shownFolders(config)) {
    for (const goal of (await names(folder)).filter(name => ids.has(name.toLowerCase()))) {
      if ((await readdir(resolveStored(config, `${folder}/${goal}`)).catch(() => [])).includes('demo.json')) found.push(`${folder}/${goal}/demo.json`)
      for (const sub of await names(`${folder}/${goal}`)) {
        const entries = await readdir(resolveStored(config, `${folder}/${goal}/${sub}`)).catch(() => [])
        if (entries.includes('demo.json')) found.push(`${folder}/${goal}/${sub}/demo.json`)
      }
    }
  }
  return [...new Set(found)]
}

/**
 * The recaps as the board keeps them for a tick: `[{ path, goal, parts: [{ key, title, steps, pending, changed }], rounds, changedAt }]`, from
 * every recap file a part of which names a step (a demo without step ids changes nothing); `changedAt`, when demo.json was
 * last written (ms): the partner writes it again with the new tries; `pending` and `changed` (T17.1), whether the part's row says its new try is still not
 * in, and whether it says what changed. A file the board cannot read is left out.
 */
export async function readRecaps(config, goalsText) {
  const recaps = []
  for (const path of await recapFiles(config, goalsText)) {
    const found = await readDemo(pictureHomeOf(config), shownRoots(config), path)
    if (found === null || found.why !== undefined) continue
    const every = found.base.sections.flatMap(section => section.rows)
    const parts = every.filter(row => row.steps.length > 0).map(row => ({ key: row.key, title: row.title, steps: row.steps, pending: isPending(row), changed: hasChanged(row), shows: row.shows ?? null }))
    // "Yes, clear them" (2026-11-04): every row, also one that shows no step, for the asks whose words name a row (`recapVerdictsOf`).
    if (parts.length > 0) recaps.push({ path, goal: found.base.goal, parts, rows: every.map(row => ({ key: row.key, title: row.title, steps: row.steps })), rounds: roundsOf(found.feedback), changedAt: found.changedAt ?? null })
  }
  return recaps
}

/**
 * Pure: where each step a recap part names stands with the person, `[{ step, goal, path, key, title, verdict, at, making }]`:
 * verdict null while they have not judged the part, 'sent-back' (`at`, ms, their Send) when the last round sent it back and
 * the demo was not written since (`changedAt` a minute after the Send or later: the new try waits for their verdict, null).
 * T17.1: a part whose row says its new try is not in yet (`pending`), or says nothing of what changed (`changed` not true: a demo.json
 * written by hand with the old pictures), stays 'sent-back' also after the demo was written; T17.2: so does a part whose close-up no checker
 * has said, after the Send, shows their words (`shows`, src/demoFeedback.mjs `showsCheck`); `making`:
 * the recap's next round is being made (src/demoFeedback.mjs `makingOf`): the person can judge nothing of it yet, so no part of
 * it counts as a verdict that waits (src/recapCard.mjs).
 * An approved part is left out: its steps are closed by the Approve (or wait as any other step, when that did not take).
 * T20.1 (the person, 2026-11-04: "5 verdicts wait while of the 5 open now, only 1 is done"): `reworkOf(recap, part)`, when given, says
 * whether a step of the part (or a fix in its chains) is under way (src/recapRound.mjs `reworkOf`: `{ step, worker }` or null): the part is
 * then being reworked, its waits carry that `rework` and none of them is a verdict that waits. Its third argument (clean-up 2, B1784 R3's
 * review, 4) is the set of every step of a part listed here (one not approved): a fix that stands in such a part waits for its verdict.
 */
export function recapWaitsOf(recaps, reworkOf = null) {
  const all = Array.isArray(recaps) ? recaps : []
  const waiting = new Set(all.flatMap(recap => {
    const stand = standOf(recap.rounds ?? [])
    return recap.parts.filter(part => stand.get(part.key)?.verdict !== 'approved').flatMap(part => part.steps)
  }))
  return all.flatMap(recap => {
    const stand = standOf(recap.rounds ?? [])
    const sent = new Map((recap.rounds ?? []).map(round => [round.n, sinceMs(round.at)]))
    const making = makingOf(recap.rounds ?? [], recap.changedAt) !== null
    return recap.parts.flatMap(part => {
      const said = stand.get(part.key)
      if (said?.verdict === 'approved') return []
      const back = said?.verdict === 'sent-back' ? sent.get(said.round) ?? null : null
      // The Send is stamped to its minute: a demo written in a later minute holds the partner's new try.
      const tried = isTriedSince(part, back, recap.changedAt)
      const verdict = said?.verdict === 'sent-back' && !tried ? 'sent-back' : null
      const at = verdict === null ? null : back
      const rework = typeof reworkOf === 'function' ? reworkOf(recap, part, waiting) ?? null : null
      return part.steps.map(step => ({ step, goal: recap.goal, path: recap.path, key: part.key, title: part.title, verdict, at, making, rework }))
    })
  })
}


/**
 * The person's "Yes, clear them" (2026-11-04, the live Q595): where every row of the recaps stands with the person, whether or not it
 * shows a step, `[{ goal, path, key, title, steps, verdict, round }]`: `verdict` their standing one ('approved' or 'sent-back', the last
 * round that judged the row; null while they have not) and its `round`; `words`: `[{ round, at, verdict, comment }]`, every round's non-empty comment on the row, oldest first. The work API closes the open asks that name an approved row
 * (autopilot.mjs `recapClosesAsk`).
 */
export function recapVerdictsOf(recaps) {
  return (Array.isArray(recaps) ? recaps : []).flatMap(recap => {
    const stand = standOf(recap.rounds ?? [])
    return (recap.rows ?? recap.parts ?? []).map(row => {
      const said = stand.get(row.key)
      // 2026-11-07: every comment of the person on the row, oldest round first (a row is matched to a part as `standOf` does, by its key).
      const words = (recap.rounds ?? []).flatMap(round => round.parts.filter(part => part.key === row.key && String(part.comment ?? '').trim() !== '')
        .map(part => ({ round: round.n, at: round.at, verdict: part.verdict, comment: String(part.comment).trim() })))
      return { goal: recap.goal, path: recap.path, key: row.key, title: row.title, steps: row.steps ?? [], verdict: said?.verdict ?? null, round: said?.round ?? null, words }
    })
  })
}
