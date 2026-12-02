// B1712: the one rule for every Windows PowerShell whose text the board reads. Windows PowerShell 5.1 writes its output in the console's
// code page (850 on this PC), and the board reads it as UTF-8: there, 31 characters of a command line become control characters
// (→ ← • ○ ▲ ...), six become a plain quote (“ ” „ ...) and ＼ a backslash, so one program with such a character broke both process
// lists for as long as it ran ("Bad control character", "Expected ',' or '}'", or a null list), é came back as � and a keeper in a
// folder named é was not found. The rule: the runner sets UTF-8 output before the script (UTF8_RULE, first, before the script's own
// `$ErrorActionPreference = 'Stop'`; a console that refuses it leaves the output as before), and every reader takes the output as UTF-8
// (`setEncoding('utf8')`: a character of several bytes may be cut between two chunks) and without a byte-order mark (`withoutMark`).
// DESIGN.md, "PowerShell's text".

/** The statement that makes PowerShell write UTF-8 without a byte-order mark; it never fails the script. */
export const UTF8_RULE = 'try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch {}'

/** `script` with the rule in front of it: what every runner gives PowerShell. */
export const inUtf8 = script => `${UTF8_RULE}\n${script}`

/** What PowerShell wrote, without a byte-order mark at its start. */
export const withoutMark = text => String(text ?? '').replace(/^﻿/, '')

/**
 * Why a JSON text could not be read, in words that hold nothing of the text: a command line in it can hold a key or the person's words,
 * and Node's "Unexpected token" errors quote a piece of it (`Unexpected token 'a', "abc..." is not valid JSON`). Only Node's whole
 * messages of a known form are kept (chat 1's review of 017ab98d: a cut at the first quote lost "',' or '}' after property value", and
 * a position may stand in the quoted text): one that ends in " at position N" (and "(line L column C)"), not an "Unexpected token",
 * keeps its words without " in JSON" and the position from its end ("Expected ',' or '}' after property value at position 58");
 * "Unexpected end of JSON input" as it is; "Unexpected token" alone, without a position; anything else "not JSON".
 */
export function jsonFault(error) {
  const message = String(error?.message ?? error ?? '')
  if (message === 'Unexpected end of JSON input') return message
  if (message.startsWith('Unexpected token')) return 'Unexpected token'
  const known = /^([^\n]+?)(?: in JSON)? at position (\d+)(?: \(line \d+ column \d+\))?$/.exec(message)
  return known === null ? 'not JSON' : `${known[1]} at position ${known[2]}`
}

/** An error whose message is `what` was not JSON, with `jsonFault`'s words. */
export class ListError extends Error {}

/** `text` (PowerShell's output, a mark allowed) as JSON; an empty text is `empty`. Throws a ListError that quotes nothing of the text. */
export function parsePsJson(text, { empty = undefined, what = 'the listing' } = {}) {
  const clean = withoutMark(text)
  if (clean.trim() === '' && empty !== undefined) return empty
  try {
    return JSON.parse(clean)
  } catch (error) {
    throw new ListError(`${what} was not JSON: ${jsonFault(error)}`)
  }
}
