// The supervisor's incidents (spec 2026-10-24, "Incidents"): each finding of a watch rule (and each rule that failed) is
// filed in the work store as an incident, `X<n>`, through the work API as the board (`incident`, src/work/api.mjs). The
// store keeps it by the finding's key: a new key opens one, the same key again only counts it (its count and last-seen
// time grow; Review Focus 2: a lasting problem is one incident, never a new line every 3 minutes), and the key of one
// that was fixed makes it "came back". Only what opened or came back goes on to the person and the partner.

import { sinceMs } from '../work/item.mjs'
import { cameBackAt } from '../work/reportLines.mjs'

const DAY = 24 * 60 * 60_000
/** How long a fixed incident stays in the view: the section counts the last 24 h and the 24 h before it (page: `supervisorCounts`). */
const FIXED_KEPT = 2 * DAY
/** The states in which an incident ended: fixed, closed (no fault left, B685), gone by itself (signals change 6). */
export const ENDED = ['fixed', 'closed', 'gone']

/**
 * B573: when an incident was last found: when it came back last (its History), else when it opened (First seen). B1728 (entry 36): its
 * "came back" line read whole (reportLines.mjs `cameBackAt`, one rule with watch.mjs and stability.mjs), never a close's why that says so.
 */
function foundAtOf(item, firstSeen) {
  const lines = item.sections?.get('History') ?? []
  for (let at = lines.length - 1; at >= 0; at -= 1) {
    const back = cameBackAt(lines[at])
    const time = back === null ? Number.NaN : sinceMs(back)
    if (Number.isFinite(time)) return time
  }
  return firstSeen
}

/**
 * Files `findings` (`{ rule, key, subject, text, evidence, since? }`, `since` when the case began, B584), one record per key in a run, through `work` (the work API
 * as the board: `body → { ok, result | why }`). Answers `{ opened, returned, counted, failed }`: the incidents' ids by
 * what became of them, and `{ key, why }` for each finding that could not be filed (tried again at the next run, as it
 * is seen again). It never throws.
 */
export async function recordFindings(findings, { work }) {
  const opened = []
  const returned = []
  const counted = []
  const failed = []
  const keys = new Set()
  for (const one of findings) {
    if (typeof one?.key !== 'string' || one.key === '' || keys.has(one.key)) continue
    keys.add(one.key)
    let done
    try {
      done = await work({ action: 'incident', key: one.key, title: one.text, subject: one.subject ?? '', evidence: one.evidence ?? '', source: one.rule, ...(Number.isFinite(one.since) ? { since: one.since } : {}) })
    } catch (error) {
      done = { ok: false, why: error instanceof Error ? error.message : String(error) }
    }
    if (done?.ok !== true || typeof done.result?.id !== 'string') {
      failed.push({ key: one.key, why: done?.why ?? 'no answer' })
      continue
    }
    const id = done.result.id
    if (done.result.opened === true) opened.push(id)
    else if (done.result.returned === true) returned.push(id)
    else counted.push(id)
  }
  return { opened, returned, counted, failed }
}

/**
 * The incidents as the section shows them, from the store's items: every one not fixed, and those fixed and seen in the
 * last two days (the section's last 24 h and the 24 h before), the newest seen first: `{ id, title, state, fix, source,
 * subject, count, firstSeen, lastSeen, since, evidence, ruleWanted, foundAt }` (`since` when it got its state, `foundAt`
 * when it opened or last came back).
 */
export function incidentsOf(items, now) {
  const value = (item, key) => {
    const one = item.head.get(key)
    return one === undefined || one === '' || one === '-' ? null : one
  }
  return [...(items?.values() ?? [])]
    .filter(item => value(item, 'Kind') === 'incident')
    .map(item => ({
      id: value(item, 'Id'), title: value(item, 'Title'), state: value(item, 'State'), fix: value(item, 'Fix'), source: value(item, 'Source'),
      subject: value(item, 'Subject'), count: Number(value(item, 'Count')) || 0, firstSeen: sinceMs(value(item, 'First seen')),
      lastSeen: sinceMs(value(item, 'Last seen')), since: sinceMs(value(item, 'Since')), evidence: value(item, 'Evidence'), ruleWanted: value(item, 'Rule wanted'),
      foundAt: foundAtOf(item, sinceMs(value(item, 'First seen'))),
    }))
    // Signals change 6: one gone by itself ends as a fixed one does.
    .filter(one => !ENDED.includes(one.state) || !(now - one.lastSeen > FIXED_KEPT))
    .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0) || String(b.id).localeCompare(String(a.id), 'en', { numeric: true }))
}

/**
 * Task 4: the incidents the person is owed a line about: open or came back, with no note of the board's about it (Via
 * supervisor, About the incident) written since it got that state. `incidents` as `incidentsOf` gives them.
 */
export function linesOwed(items, incidents) {
  const value = (item, key) => {
    const one = item.head.get(key)
    return one === undefined || one === '' || one === '-' ? null : one
  }
  const told = new Map()
  for (const item of items?.values() ?? []) {
    if (value(item, 'Kind') !== 'note' || value(item, 'Via') !== 'supervisor') continue
    const about = (item.sections?.get('About') ?? [])[0]?.trim()
    const at = sinceMs(value(item, 'Since'))
    if (typeof about === 'string' && Number.isFinite(at)) told.set(about, Math.max(told.get(about) ?? -Infinity, at))
  }
  return incidents.filter(one => (one.state === 'open' || one.state === 'came back') && !((told.get(one.id) ?? -Infinity) >= (Number.isFinite(one.since) ? one.since : Infinity)))
}
