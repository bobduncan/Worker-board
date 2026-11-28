// P3, the go-live line's runner (chat 1's go, 2026-11-28): a loop of the board that writes the CPU mode file (the person's board), every
// ~30 s. It never starts a landing while Pause all is on, while the CPU mode is not full, or while a landing holds data/landing.lock.
// It takes the first item of the line not held, merges origin/main into its branch itself (a temporary worktree in the OS temp folder,
// merge, push, removed again), then starts tools/land.ps1 detached and hidden, so the landing outlives the board's own restart that
// land.ps1 makes. The result is read from data/landings.jsonl by branch and head at or after the start, also after a restart of the
// board (the line's file keeps the landing's pid and start). The plain rules are src/work/goliveLine.mjs; everything that touches the
// PC is a seam here (`git`, `runLand`, `readLandings`, `now`, ...), so the tests replay a line with fakes.

import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { failingFiles, pidRuns } from './landing.mjs'
import { landingOf, landingResult, landingsOf, lineFileOf, nextItem, readLine, startHold, updateLine, withChange, withoutItem } from './work/goliveLine.mjs'

/** How often the board looks at the line. */
export const LINE_EVERY_MS = 30_000
const GIT_MS = 120_000

/** git as the runner calls it: `{ code, out, err }`, never throwing; always hidden (no console window pops up). */
export function gitCall(args, { cwd, timeout = GIT_MS } = {}) {
  return new Promise(resolve => {
    execFile('git', ['--no-optional-locks', ...args], { cwd, timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      resolve({ code: error === null ? 0 : (Number.isInteger(error.code) ? error.code : 1), out: String(stdout ?? '').trim(), err: String(stderr ?? '').trim() })
    })
  })
}

/** The options land.ps1 is started with: its own process group (it outlives the board), no console window, no pipes held. */
export const LAND_SPAWN_OPTIONS = Object.freeze({ detached: true, windowsHide: true, stdio: 'ignore' })

/** Starts `<board>/tools/land.ps1 <branch> -By "<by>"` detached and hidden; its pid (null when it could not start). */
export function startLand({ boardDir, branch, by, start = spawn }) {
  const child = start('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(boardDir, 'tools', 'land.ps1'), branch, '-By', by], { cwd: boardDir, ...LAND_SPAWN_OPTIONS })
  child.on?.('error', () => {})
  child.unref?.()
  return Number.isInteger(child.pid) ? child.pid : null
}

/** The `-By` of a landing the line starts, ASCII only (it goes through a command line): "go-live line - <step> - <worker>". */
export const lineBy = item => `go-live line - ${item.step} - ${item.by || 'its builder'}`

/**
 * Merges origin/main into the item's head in a temporary worktree and pushes the result to the branch: `{ ok: true, head }` (the head
 * that lands: the merge, or the item's own head when main is in it already), `{ conflict: true, why, files }`, or `{ ok: false, why }`
 * (git did not answer: tried again at the next pass). The branch on origin must still be at the item's head (it was checked so at
 * `line`). The main checkout's own branch is set to the head that lands (land.ps1 lands `refs/heads/<branch>` of the main checkout).
 */
export async function mergeMain(item, { git = gitCall, boardDir, tempRoot = tmpdir(), id = () => randomBytes(4).toString('hex') }) {
  const fetched = await git(['fetch', '-q', 'origin', 'main', item.branch], { cwd: boardDir })
  if (fetched.code !== 0) return { ok: false, why: `fetch from origin failed: ${fetched.err || fetched.out || `code ${fetched.code}`}` }
  const remote = await git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${item.branch}^{commit}`], { cwd: boardDir })
  if (remote.code !== 0 || remote.out === '') return { conflict: true, why: `${item.branch} is gone from origin`, files: [] }
  if (remote.out.toLowerCase() !== item.head.toLowerCase()) return { conflict: true, why: `${item.branch} moved on origin after it went in the line (${remote.out.slice(0, 8)}, not ${item.head.slice(0, 8)}): put it in the line again`, files: [] }
  const dir = join(tempRoot, `golive-${item.step}-${id()}`)
  const added = await git(['worktree', 'add', '-q', '--detach', dir, item.head], { cwd: boardDir })
  if (added.code !== 0) return { ok: false, why: `a merge worktree could not be made: ${added.err || added.out}` }
  try {
    const merged = await git(['merge', '--no-edit', '-q', 'origin/main'], { cwd: dir })
    if (merged.code !== 0) {
      const unmerged = await git(['diff', '--name-only', '--diff-filter=U'], { cwd: dir })
      const files = unmerged.out === '' ? [] : unmerged.out.split(/\r?\n/).map(one => one.trim()).filter(Boolean)
      await git(['merge', '--abort'], { cwd: dir })
      return { conflict: true, why: `merging origin/main into ${item.branch} conflicts${files.length === 0 ? '' : ` in ${files.join(', ')}`}`, files }
    }
    const head = (await git(['rev-parse', 'HEAD'], { cwd: dir })).out.toLowerCase()
    if (!/^[0-9a-f]{40}$/.test(head)) return { ok: false, why: 'the merged head could not be read' }
    if (head !== item.head.toLowerCase()) {
      const pushed = await git(['push', '-q', 'origin', `HEAD:refs/heads/${item.branch}`], { cwd: dir })
      if (pushed.code !== 0) return { ok: false, why: `the merge could not be pushed: ${pushed.err || pushed.out}` }
    }
    const set = await git(['update-ref', `refs/heads/${item.branch}`, head], { cwd: boardDir })
    if (set.code !== 0) return { ok: false, why: `the branch could not be set to the merge: ${set.err || set.out}` }
    return { ok: true, head }
  } finally {
    await git(['worktree', 'remove', '--force', dir], { cwd: boardDir })
    await git(['worktree', 'prune'], { cwd: boardDir })
  }
}

/**
 * The runner. `pass()` makes one look and answers what it did: `{ did, step?, why? }` (`did`: 'none', 'landing', 'started', 'landed',
 * 'again', 'returned', 'gone', 'error'). Seams: `git`, `runLand({ branch, by })` → pid, `readLandings()` → landings lines (goliveLine.mjs
 * `landingsOf`), `now()`, `paused()`, `level()`, `lockBusy()` (a words of who lands, or null), `runs(pid)`, `stepState(id)` (null when
 * unknown), `apply(body)` (the work API as the board), `readLog(path)` (a gate log's text, or null).
 */
export function goliveRunner({ dataDir, boardDir, git = gitCall, runLand = ({ branch, by }) => startLand({ boardDir, branch, by }), readLandings = async () => landingsOf(await readFile(join(dataDir, 'landings.jsonl'), 'utf8').catch(() => '')),
  now = Date.now, paused = async () => false, level = async () => 'full', lockBusy = () => null, runs = pidRuns, stepState = async () => null, apply, readLog = path => readFile(path, 'utf8').catch(() => null), tempRoot = tmpdir() }) {
  const file = lineFileOf(dataDir)
  let running = null

  const failingOf = async gateLog => {
    if (typeof gateLog !== 'string' || gateLog === '') return []
    const text = await readLog(gateLog)
    return typeof text === 'string' ? failingFiles(text) : []
  }
  /** Gives the step back; the item leaves the line once the store took it (or the step is no longer in the line). */
  const giveBack = async (item, { why, gateLog = null, failing = [] }) => {
    const done = await apply({ action: 'line-returned', id: item.step, why, gateLog, failing })
    if (done?.ok === true || done?.status === 409 || done?.status === 404) await updateLine(file, line => withoutItem(line, item.step))
    return { did: done?.ok === true ? 'returned' : 'error', step: item.step, why: done?.ok === true ? why : done?.why ?? 'line-returned was refused' }
  }

  const settle = async item => {
    const result = landingResult(item, await readLandings(), { now: now(), runs })
    if (result === null) return { did: 'landing', step: item.step }
    if (result.kind === 'gone') {
      await updateLine(file, line => withChange(line, item.step, { goneAt: now() }))
      return { did: 'gone', step: item.step }
    }
    if (result.kind === 'again') {
      // Only the slot was busy: it stays first, waiting, and is tried at the next pass.
      await updateLine(file, line => withChange(line, item.step, { state: 'waiting', pid: undefined, startedAt: undefined, goneAt: undefined }))
      return { did: 'again', step: item.step, why: result.line.why }
    }
    if (result.kind === 'landed') {
      const done = await apply({ action: 'line-landed', id: item.step, merged: result.line.after ?? item.head, at: result.line.at, result: item.result, whole: item.whole, inLineAt: item.at })
      if (done?.ok === true || done?.status === 409 || done?.status === 404) await updateLine(file, line => withoutItem(line, item.step))
      return { did: done?.ok === true ? 'landed' : 'error', step: item.step, ...(done?.ok === true ? {} : { why: done?.why ?? 'line-landed was refused' }) }
    }
    return giveBack(item, { why: result.why, gateLog: result.gateLog, failing: await failingOf(result.gateLog) })
  }

  const once = async () => {
    // The items whose step left the line (taken out, dropped, done) leave the file; a landing one stays until its result is read.
    for (const one of (await readLine(file)).items) {
      if (one.state === 'landing') continue
      const state = await stepState(one.step)
      if (state !== null && state !== 'in line') await updateLine(file, line => withoutItem(line, one.step))
    }
    const line = await readLine(file)
    const landing = landingOf(line)
    if (landing !== null) return settle(landing)
    const next = nextItem(line)
    if (next === null) return { did: 'none', why: line.items.length === 0 ? 'the line is empty' : 'every item is held' }
    const hold = startHold({ paused: await paused(), level: await level(), lockBusy: lockBusy() })
    if (hold !== null) return { did: 'none', why: hold }
    const merged = await mergeMain(next, { git, boardDir, tempRoot })
    if (merged.conflict === true) return giveBack(next, { why: merged.why })
    if (merged.ok !== true) {
      await updateLine(file, kept => withChange(kept, next.step, { lastError: merged.why }))
      return { did: 'error', step: next.step, why: merged.why }
    }
    const startedAt = now()
    const pid = await runLand({ branch: next.branch, by: lineBy(next) })
    await updateLine(file, kept => withChange(kept, next.step, { state: 'landing', head: merged.head, pid: Number.isInteger(pid) ? pid : null, startedAt, lastError: undefined }))
    return { did: 'started', step: next.step, pid }
  }

  return {
    file,
    /** One look; a look while one runs waits for it and answers its result. */
    pass() {
      if (running === null) running = once().finally(() => { running = null })
      return running
    },
  }
}

/** The CPU mode the runner goes by: the heavy-run queue's mode file (`level` full or low), else the board's own level. */
export async function modeLevel({ modeFile, fallback = () => 'full', read = path => readFile(path, 'utf8') }) {
  try {
    const level = JSON.parse(String(await read(modeFile)).replace(/^﻿/, ''))?.level
    if (level === 'full' || level === 'low') return level
  } catch {
    // no mode file (no core map): the board's own level
  }
  return fallback()
}
