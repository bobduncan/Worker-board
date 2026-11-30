// The person, 2026-11-30, on the popup of Q961 ("... pin B1607 and then B1606 ..."): "in the popup i cant link links like
// B1607". A click on a step's id in the popup of an ask closed the popup and opened nothing: the step's window has no ask,
// and B402's check read that as "this ask was answered elsewhere". A link to another ask, or to a place, did open.
// The page is clicked through the DOM harness (B415). Made-up names only.

import assert from 'node:assert/strict'
import test from 'node:test'

import { openPage } from './pageHarness.mjs'
import { MIN, NOW, ask, asSent, build, parsed, sinceOf } from './partnerState.mjs'

const AT = NOW - 10 * MIN
/** Q961's shape: the main chat asks the person to do something, its title names a step and another ask. */
const Q5 = parsed(`Id: Q5\nKind: ask\nTitle: If you want the hedge sooner, pin B12 to a worker (Q6 waits for it).\nState: open\nOwner: Lead\nSince: ${sinceOf(AT)}\nFiled: ${AT}\nAsks: do\nBlocking: no\n`)
const stateWith = items => asSent(build(items))
const both = () => stateWith([Q5, ask('Q6', null, AT + MIN)])

test('a click on a step in an ask\'s popup opens that step, which stays open when the page reads the board again', async () => {
  const page = await openPage({ state: both(), hash: 'details=Q5' })
  try {
    assert.equal(page.text('#details h2'), 'Lead needs your answer')
    await page.click('#details .calm-question [data-ask-link="B12"]')
    assert.equal(page.find('#details').open, true, 'the popup is not just closed')
    assert.match(page.text('#details'), /Plant the hedge/)
    assert.equal(page.all('#details .calm-question').length, 0, 'the step, no longer the ask')
    await page.reread()
    assert.equal(page.find('#details').open, true, 'and it stays open')
    assert.match(page.text('#details'), /Plant the hedge/)
  } finally { await page.close() }
})

test('the note typed in the popup is still there when its ask is opened again after a look at the step', async () => {
  const page = await openPage({ state: both(), hash: 'details=Q5' })
  try {
    await page.type('#details [data-calm-words]', 'after the hedge')
    await page.click('#details .calm-question [data-ask-link="B12"]')
    page.window.location.hash = '#details=Q5'
    page.window.dispatchEvent(new page.window.Event('hashchange'))
    assert.equal(page.text('#details h2'), 'Lead needs your answer')
    assert.equal(page.find('#details [data-calm-words]').value, 'after the hedge')
  } finally { await page.close() }
})

test('a click on another ask in an ask\'s popup opens that ask', async () => {
  const page = await openPage({ state: both(), hash: 'details=Q5' })
  try {
    await page.click('#details .calm-question [data-ask-link="Q6"]')
    assert.equal(page.find('#details').open, true)
    assert.equal(page.text('#details h2'), 'Digger needs your answer')
    assert.match(page.text('#details .calm-question'), /Number or bar\?/)
  } finally { await page.close() }
})

test('B402 still holds: the popup of an ask closes by itself once the ask is answered elsewhere, or gone', async () => {
  const answered = parsed(`Id: Q5\nKind: ask\nTitle: If you want the hedge sooner, pin B12 to a worker (Q6 waits for it).\nState: answered\nOwner: Lead\nSince: ${sinceOf(AT)}\nFiled: ${AT}\nAsks: do\nBlocking: no\n\n## Answer\nDone\n`)
  for (const [what, items] of [['answered', [answered]], ['gone', []]]) {
    let now = both()
    // Opened from the list, as the person does (an address that names the ask would open it again, as answered).
    const page = await openPage({ state: () => now })
    try {
      await page.click('[data-details="work:Q5"]')
      assert.equal(page.text('#details h2'), 'Lead needs your answer')
      now = stateWith([...items, ask('Q6', null, AT + MIN)])
      await page.reread()
      assert.equal(page.find('#details').open, false, what)
    } finally { await page.close() }
  }
})
