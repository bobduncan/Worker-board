// T5 B1: `load`, in the brief's order: guards, fetch (clone the first time, fast-forward after), what this PC changed, the backup,
// the writes (the carry set's targets only), the practice pause, the times, the pictures, the user settings, the record, the summary.
// Roots and outside calls come in as in save.mjs.

import * as nodeFs from 'node:fs'
import { join, dirname } from 'node:path'

import { absentAs, again, writeAtomic } from '../write.mjs'
import { FOCUS_LINE } from '../goals.mjs'
import { blobOf, blobOfFile, ensureDataClone, fastForward, hasIdentity, lines, readIfThere, remoteBranch } from './git.mjs'
import { loadGuards } from './guards.mjs'
import { parseTimes, restoreTimes } from './times.mjs'
import { readRecord, writeRecord } from './record.mjs'
import { HALF_LAYOUT_TEXT, IN_PLACE_TEXT, branchFor, clockOf, halfLayoutRefusal, isHalfMoved, isInPlace, layoutOf, layoutRefusal } from './save.mjs'
import { dataOf, picturesOf } from '../projectPaths.mjs'

const slashes = path => String(path).replace(/\\/g, '/')
const SET_ROOTS = ['home/', 'data/', 'board/', 'memory/']
export const stampOf = ms => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '').replace('T', '-')

/**
 * One load. `roots`: boardDir, project, config (this PC's current, or null on a first load), gameRepo, workDir, dataDir,
 * isExplicitData, remote, picturesFolder, memoryDir, userSettingsFile. `options`: practice, dryRun, park, undo (a stamp), userSettings,
 * picturesOnly, journal, log, now. `deps`: git, set (B2), pictures (B3), fs (readFile, writeFile, mkdir, rm, stat, readdir, utimes,
 * copyFile), boardAnswers(), keepers(), lockAgeMs(), recordFile, lacks() -> [text].
 */
export async function load(roots, options = {}, deps) {
  const { practice = false, dryRun = false, park = false, now = Date.now(), log = () => {}, journal = () => {} } = options
  const { git, set, pictures, fs } = deps
  const branch = branchFor(practice)
  const record = await readRecord(deps.recordFile, fs)
  const backupRoot = join(roots.boardDir, 'data', 'carry-backup')
  const warnings = []

  // ---- guards that need no data (--undo and --pictures-only pass them too)
  const facts = { boardAnswers: await deps.boardAnswers(), keepers: await deps.keepers(), lockAgeMs: await deps.lockAgeMs(), changed: [], fromPractice: false, practiceData: false, noLoadYet: options.picturesOnly === true && record.last === null }
  const early = loadGuards(facts, { park })
  if (early.refusals.length > 0) return refused(early, log)
  // Review f: the moved layout (the data home IS the data folder) is loaded onto by nothing until Round C.
  if (isInPlace(roots)) { log(`Refused: ${IN_PLACE_TEXT}`); return { ok: false, refusals: [{ code: 'in-place', text: IN_PLACE_TEXT, who: 'Round C' }], warnings } }
  // Round 3, review 2: a chat home without a data home would misplace the store (data/ lands nowhere, home/ holds none): refused as save does.
  if (isHalfMoved(roots)) { log(`Refused: ${HALF_LAYOUT_TEXT}`); return { ok: false, refusals: [halfLayoutRefusal()], warnings } }
  if (options.undo) return undo({ roots, stamp: options.undo, fs, log, journal, backupRoot })

  // ---- fetch. The rehearsal of 2026-11-17: a load whose branch origin lacks (no save of this kind from another PC yet) touches
  // nothing: the clone-or-init of before made an empty local branch, and the real load then refused "unrelated histories".
  const upstream = await remoteBranch(git, roots.boardDir, roots.remote, branch)
  if (upstream === null) {
    log(`Nothing to load: origin has no ${branch} yet (no ${practice ? 'practice' : 'final'} save from another PC); nothing here was changed`)
    return { ok: false, refusals: [{ code: 'empty', text: `origin has no ${branch} yet`, who: 'the other PC' }], warnings }
  }
  const clone = await ensureDataClone({ git, dir: roots.dataDir, remote: roots.remote, branch, fs })
  const moved = clone.made === 'kept' ? await fastForward({ git, dir: roots.dataDir, branch }) : { before: null, after: clone.head }
  // F156 (chat 1): a saved.json that is held or cannot be read stops the load (readIfThere throws); only one that is not there is "no save".
  const savedText = await readIfThere(fs, join(roots.dataDir, 'saved.json'), 'utf8')
  const saved = savedText === null ? null : JSON.parse(savedText)
  if (saved === null) { log(`Nothing to load: ${branch} holds no save yet`); return { ok: false, refusals: [{ code: 'empty', text: `${branch} holds no save yet`, who: 'the other PC' }], warnings } }
  facts.practiceData = saved.kind === 'practice' && !practice
  // T5.2 A8: `home/` goes back to the chat home, `data/` to the data home (the project today; `data/` is not placed without one).
  const targetsOf = { project: roots.project, boardDir: roots.boardDir, memoryDir: roots.memoryDir, chatHome: roots.chatHome ?? null, dataHome: roots.dataHome ?? null }

  // Review b (round 3, review 4: before --pictures-only too): the save's layout must be this PC's (a save made before the rule is the project layout).
  if ((saved.layout ?? 'project') !== layoutOf(roots)) {
    const refusal = layoutRefusal(saved.layout ?? 'project', layoutOf(roots))
    log(`Refused: ${refusal.text}`)
    return { ok: false, refusals: [refusal], warnings }
  }

  // ---- --pictures-only: the pictures step again, after a full load (the record keeps the Drive folder given)
  if (options.picturesOnly) {
    const got = await fromDrive({ roots, pictures, fs, dryRun, log, journal })
    if (!dryRun && roots.picturesFolder !== null && roots.picturesFolder !== record.picturesHome) { await writeRecord(deps.recordFile, { ...record, picturesHome: roots.picturesFolder }, fs); journal(deps.recordFile) }
    log(`${dryRun ? 'Dry run' : 'Pictures'} ${clockOf(now)}: ${got.copied} pictures copied (${got.kept} kept, ${got.missing.length} missing)`)
    return { ok: true, refusals: [], warnings, pictures: got }
  }

  // ---- the set and what this PC changed since its last sync. F156: a cut or failed ls-files throws (lines), never an empty save.
  const paths = lines(await git(roots.dataDir, ['ls-files', '--', ...SET_ROOTS.map(root => root.replace(/\/$/, ''))])).map(slashes)
  const plan = []
  for (const to of paths) {
    const target = set.targetOf(to, targetsOf)
    if (target === null || target === undefined) continue
    const bytes = await fs.readFile(join(roots.dataDir, ...to.split('/')))
    const blob = blobOf(bytes)
    const here = await blobOfFile(target, fs)
    plan.push({ to, target, bytes, blob, here, same: here === blob })
  }
  // Review c: the project's settings file (settings/board-settings.json, A8) is an item of the plan: the changed-here check, the backup
  // and --undo hold for it as for the rest; it goes where this PC's own `data` says (the roots), and a PC without one is told.
  const settingsTo = 'settings/board-settings.json'
  const settingsBytes = await readIfThere(fs, join(roots.dataDir, ...settingsTo.split('/')))
  const settingsTarget = roots.projectSettingsFile ?? set.projectSettingsFileOf?.(roots.config) ?? null
  if (settingsBytes !== null) {
    if (settingsTarget === null) warnings.push('settings/board-settings.json was carried, but this PC has no data home (config.json `data`): it stays in the data folder')
    else {
      const here = await blobOfFile(settingsTarget, fs)
      plan.push({ to: settingsTo, target: settingsTarget, bytes: settingsBytes, blob: blobOf(settingsBytes), here, same: here === blobOf(settingsBytes) })
    }
  }
  const lastBlobs = record.last?.blobs ?? {}
  // Round 3, review 5a: the first load after a layout switch finds the store's files under the other root in the record (home/ became data/, or
  // back): the same file under the other home is the one to compare with, else the switch would hide every change made here.
  const otherRoot = to => (to.startsWith('data/') ? `home/${to.slice('data/'.length)}` : to.startsWith('home/') ? `data/${to.slice('home/'.length)}` : to)
  const lastBlobOf = to => lastBlobs[to] ?? lastBlobs[otherRoot(to)]
  facts.changed = plan.filter(one => one.here !== null && !one.same && lastBlobOf(one.to) !== undefined && lastBlobOf(one.to) !== one.here).map(one => ({ path: one.to, target: one.target }))
  facts.fromPractice = record.last?.command === 'load' && record.last.kind === 'practice' && !practice
  const guarded = loadGuards(facts, { park })
  warnings.push(...guarded.warnings)
  if (guarded.refusals.length > 0) return refused(guarded, log, warnings)

  // ---- settings, read before any write. F156 (chat 1's review): a held or unreadable carried config stops the load (readIfThere);
  // only one that is not there is skipped. F156 (delta review): read here, before the backup and the writes, so a held one stops the
  // load with nothing replaced (it was read after the writes: a half-done load with no backup stamp shown).
  const carriedText = await readIfThere(fs, join(roots.dataDir, 'settings', 'config.json'), 'utf8')
  let nextConfig = null
  if (carriedText !== null) {
    // A first load has no config.json here (roots.config null): nothing of this PC's to keep. Review 4: what this PC keeps is its RAW
    // config.json (codex, label, sync, %ENV% paths as written), never the parsed config with its defaults.
    // B1707 (chat 1's review): config.json is written back below, so only one that is not there or does not parse falls back to the
    // parsed config; any other error (tried again first) stops the load before this PC's settings are written over.
    const currentRaw = roots.config === null ? {} : await again(() => fs.readFile(join(roots.boardDir, 'config.json'), 'utf8')).then(text => JSON.parse(text.replace(/^\uFEFF/, '')) ?? {}).catch(error => { if (error?.code === 'ENOENT' || error instanceof SyntaxError) return roots.config ?? {}; throw error })
    nextConfig = set.settingsFromCarry(JSON.parse(carriedText), { project: roots.project, boardDir: roots.boardDir, current: currentRaw })
  }
  // ---- the user settings, read and merged before any write too. F156 clean-up (C7): a held, BOM or broken settings.json stops the
  // load here, with nothing replaced (it was read after every write: a half-done load with no record).
  let userMerge = null
  if (options.userSettings) {
    const carriedUser = await fs.readFile(join(roots.dataDir, 'settings', 'user.json'), 'utf8').then(text => JSON.parse(text)).catch(() => null)
    if (carriedUser !== null) {
      // B1707 (chat 1's review): written back below, so only a file that is not there is '{}'; any other error stops the load.
      const theirsRaw = await again(() => fs.readFile(roots.userSettingsFile, 'utf8')).catch(absentAs(null))
      const merged = set.mergeUserSettings(JSON.parse((theirsRaw ?? '{}').replace(/^\uFEFF/, '')), carriedUser)
      userMerge = { theirsRaw, carriedUser, merged, added: merged.added ?? [] }
    }
  }

  // ---- backup, outside the game repo
  const stamp = stampOf(now)
  const backupDir = join(backupRoot, stamp)
  const replaced = plan.filter(one => !one.same && one.here !== null)
  // Review c: a settings file this load CREATES is in the manifest too, so --undo removes it (the board would run on the other PC's otherwise).
  const createdSettings = plan.find(one => one.to === settingsTo && one.here === null) ?? null
  // F156 clean-up (C8): every read the backup needs happens before its folder is made, so a held file stops the load with no
  // carry-backup/<stamp>/ left without its backup.json.
  const configHere = roots.config === null ? null : await readIfThere(fs, join(roots.boardDir, 'config.json'), 'utf8')
  // F156 clean-up (C9): config.json is backed up whenever this load writes it (a reload of the same save wrote it with no backup).
  const configWritten = nextConfig !== null && configHere !== null
  const userWritten = userMerge !== null && userMerge.added.length > 0
  const backedUp = replaced.length > 0 || createdSettings !== null || configWritten || userWritten
  // F164 (review round 2): what the backup holds, counted the same way for a dry run (which writes none) as backup.json is written below.
  const toBackUp = backedUp ? replaced.length + (createdSettings !== null ? 1 : 0) + (configHere !== null ? 1 : 0) + (userWritten ? 1 : 0) : 0
  const keptBytes = []
  if (!dryRun && backedUp) for (const one of replaced) keptBytes.push(await fs.readFile(one.target))
  const manifest = []
  if (!dryRun && backedUp) {
    await fs.mkdir(backupDir, { recursive: true })
    for (const [n, one] of replaced.entries()) {
      const kept = join(backupDir, ...one.to.split('/'))
      await fs.mkdir(dirname(kept), { recursive: true })
      await fs.writeFile(kept, keptBytes[n])
      manifest.push({ to: one.to, target: one.target })
    }
    if (createdSettings !== null) manifest.push({ to: createdSettings.to, target: createdSettings.target, created: true })
    if (configHere !== null) { await fs.writeFile(join(backupDir, 'config.json'), configHere); manifest.push({ to: 'config.json', target: join(roots.boardDir, 'config.json') }) }
    // F156 clean-up review (point 2): in the manifest, so --undo puts ~/.claude/settings.json back too (or removes the one this load made).
    if (userWritten) await keepUserSettings(fs, backupDir, manifest, roots.userSettingsFile, userMerge.theirsRaw)
    await fs.writeFile(join(backupDir, 'backup.json'), JSON.stringify({ at: now, files: manifest }, null, 2) + '\n')
    journal(backupDir)
    // F164 (point 3): the stamp is named as soon as the backup is whole, not only in the summary.
    log(`Backup kept in ${undoWords(stamp)}`)
  }

  // F164 (point 3): a failure after the backup names it, so the person can put this PC's files back.
  try {
    // ---- write the set's targets
    const written = []
    const blobs = {}
    for (const one of plan) {
      blobs[one.to] = one.blob
      if (one.same) continue
      if (!dryRun) {
        await fs.mkdir(dirname(one.target), { recursive: true })
        // Round 3, review 7: the board reads its settings file at any moment (P4): never a torn one.
        if (one.to === settingsTo) await writeAtomic(one.target, one.bytes)
        else await fs.writeFile(one.target, one.bytes)
        journal(one.target)
      }
      written.push(one.to)
    }
    // ---- settings (read and made above, before any write)
    if (nextConfig !== null && !dryRun) { await writeAtomic(join(roots.boardDir, 'config.json'), `${JSON.stringify(nextConfig, null, 2)}\n`); journal(join(roots.boardDir, 'config.json')) }
    // (The project's settings file is an item of the plan above, review c.)
    // ---- a practice load starts paused
    if (practice && !dryRun) {
      await fs.mkdir(roots.workDir, { recursive: true })
      await writeAtomic(join(roots.workDir, 'pause.json'), `${JSON.stringify({ state: 'pausing', since: now, by: 'carry load --practice' })}\n`)
      journal(join(roots.workDir, 'pause.json'))
    }
    // ---- times
    const times = parseTimes(await fs.readFile(join(roots.dataDir, 'times.json'), 'utf8').catch(() => ''))
    const timed = dryRun ? { restored: [], kept: [], missing: [] } : await restoreTimes(times, {
      targetOf: path => (path.startsWith('game/') ? join(roots.gameRepo || roots.project, ...path.slice('game/'.length).split('/')) : set.targetOf(path, targetsOf)),
      blobOfFile: file => blobOfFile(file, fs), fs, journal,
    })
    // ---- pictures
    const got = await fromDrive({ roots, pictures, fs, dryRun, log, journal })
    // ---- the user settings
    // (read, merged and backed up above, before any write: C7)
    let added = userMerge?.added ?? []
    if (!dryRun && added.length > 0) {
      // F156 clean-up review (point 3): read early (C7), written late: the file is read again just before the write, and a change made
      // in between (by Claude, the person) is merged again from the new text, never written over. The backup follows the new text.
      const nowRaw = await again(() => fs.readFile(roots.userSettingsFile, 'utf8')).catch(absentAs(null))
      let merged = userMerge.merged
      if (nowRaw !== userMerge.theirsRaw) {
        merged = set.mergeUserSettings(JSON.parse((nowRaw ?? '{}').replace(/^\uFEFF/, '')), userMerge.carriedUser)
        added = merged.added ?? []
        await keepUserSettings(fs, backupDir, manifest, roots.userSettingsFile, nowRaw)
        await fs.writeFile(join(backupDir, 'backup.json'), JSON.stringify({ at: now, files: manifest }, null, 2) + '\n')
      }
      if (added.length > 0) {
        await writeAtomic(roots.userSettingsFile, `${JSON.stringify(merged.merged, null, 2)}\n`)
        journal(roots.userSettingsFile)
      }
    }
    // ---- the record
    if (!dryRun) {
      await writeRecord(deps.recordFile, {
        picturesHome: roots.picturesFolder ?? record.picturesHome, keepSet: record.keepSet,
        synced: { ...record.synced, [branch]: moved.after },
        last: { kind: practice ? 'practice' : 'final', command: 'load', at: now, branch, commit: moved.after, blobs },
      }, fs)
      journal(deps.recordFile)
    }
    // ---- the summary
    const heldWords = await fs.readFile(join(roots.dataDir, 'held-words.json'), 'utf8').then(text => JSON.parse(text)).catch(() => [])
    const focus = focusOf(plan)
    log(`${dryRun ? 'Dry run' : 'Loaded'} ${clockOf(now)}: ${plan.length} items (${written.length} written, ${dryRun ? `${toBackUp} would be backed up` : `${manifest.length} backed up`}${backedUp && !dryRun ? ` under data/carry-backup/${stamp}` : ''}), focus ${focus ?? 'unknown'}, ${got.copied} pictures (${got.kept} kept, ${got.missing.length} missing), times: ${timed.restored.length} restored, ${timed.kept.length} kept`)
    for (const one of warnings) log(`Warning: ${one}`)
    for (const one of saved.boardSteps ?? []) log(`Board step ${one.id} (${one.state}): ${one.why}; still held for the board PC`)
    for (const one of heldWords) log(`Held word for ${one.chat}${one.step ? ` (${one.step})` : ''}, retype it: ${String(one.words).split('\n')[0].slice(0, 160)}`)
    for (const one of added) log(`User settings: added ${one}`)
    for (const one of await deps.lacks()) log(`This PC lacks: ${one}`)
    // F156 (delta review): the load is done here; a failed identity look is a warning, never a failed load.
    const identity = await hasIdentity(git, roots.boardDir).catch(error => { warnings.push(`the git identity could not be checked: ${error.message}`); log(`Warning: the git identity could not be checked: ${error.message}`); return true })
    if (!identity) log('This PC lacks: a git identity (user.name and user.email)')
    return { ok: true, refusals: [], warnings, written, replaced: replaced.map(one => one.to), stamp: backedUp && !dryRun ? stamp : null, timed, pictures: got, heldWords, boardSteps: saved.boardSteps ?? [], added, commit: moved.after, saved }
  } catch (error) {
    throw backedUp && !dryRun ? keptIn(error, stamp) : error
  }
}

async function fromDrive({ roots, pictures, fs, dryRun, log, journal }) {
  if (roots.picturesFolder === null) { log('No Drive folder (--pictures): the pictures were not copied'); return { copied: 0, kept: 0, missing: [] } }
  const record = await fs.readFile(join(roots.dataDir, 'pictures.json'), 'utf8').then(text => JSON.parse(text)).catch(() => [])
  // T5.2 A8: the pictures stand where the table puts the roots (picturesOf once `data` is set; the project today); the Drive folder keeps the project's name.
  const picturesBase = roots.config && dataOf(roots.config) !== null ? picturesOf(roots.config) : roots.project
  const got = await pictures.fromDrive({ record, project: picturesBase, folder: roots.picturesFolder, name: roots.project.split(/[\\/]/).filter(Boolean).at(-1), dryRun, fs: nodeFs })
  for (const one of got.copiedPaths ?? []) journal(one)
  return { copied: got.copied ?? 0, kept: got.kept ?? 0, missing: got.missing ?? [] }
}

/** F164: where a backup is kept, with the summary's path, and the real command that puts it back. */
export const undoWords = stamp => `data/carry-backup/${stamp} (\`npm run load -- --undo ${stamp}\` puts it back)`

/** F164 (point 3): the error of a failure after the backup, naming where this PC's files are kept and how to put them back. */
function keptIn(error, stamp) {
  const words = `; this PC's files are kept in ${undoWords(stamp)}`
  if (error instanceof Error) { error.message += words; return error }
  return new Error(`${String(error)}${words}`)
}

/** The user settings as they are now into the backup and its manifest (replacing an earlier entry); a file not there is `created`. */
async function keepUserSettings(fs, backupDir, manifest, target, raw) {
  const at = manifest.findIndex(one => one.to === 'user-settings.json')
  if (at >= 0) manifest.splice(at, 1)
  if (raw === null) { await fs.rm(join(backupDir, 'user-settings.json'), { force: true }); manifest.push({ to: 'user-settings.json', target, created: true }); return }
  await fs.writeFile(join(backupDir, 'user-settings.json'), raw)
  manifest.push({ to: 'user-settings.json', target })
}

/** `--undo <stamp>`: the backup's files back where they were. */
async function undo({ roots, stamp, fs, log, journal, backupRoot }) {
  const dir = join(backupRoot, stamp)
  // F156 (chat 1's review): a held or unreadable backup stops the undo (readIfThere); only one that is not there is "no backup".
  const manifestText = await readIfThere(fs, join(dir, 'backup.json'), 'utf8')
  const manifest = manifestText === null ? null : JSON.parse(manifestText)
  if (manifest === null) { log(`No backup ${stamp} under ${backupRoot}`); return { ok: false, refusals: [{ code: 'no-backup', text: `no backup ${stamp}`, who: 'you' }], warnings: [] } }
  let restored = 0
  for (const one of manifest.files ?? []) {
    // Review c: a file the load created (the project's settings file) is taken away again.
    if (one.created === true) { await fs.rm(one.target, { force: true }); journal(one.target); restored += 1; continue }
    const kept = join(dir, ...one.to.split('/'))
    const bytes = await readIfThere(fs, kept)
    if (bytes === null) continue
    await fs.mkdir(dirname(one.target), { recursive: true })
    await writeAtomic(one.target, bytes)
    journal(one.target)
    restored += 1
  }
  log(`Undone ${stamp}: ${restored} file(s) put back`)
  return { ok: true, refusals: [], warnings: [], restored }
}

const refused = (guarded, log, warnings = []) => {
  for (const one of guarded.refusals) log(`Refused: ${one.text}`)
  for (const one of [...warnings, ...guarded.warnings]) log(`Warning: ${one}`)
  return { ok: false, refusals: guarded.refusals, warnings: [...warnings, ...guarded.warnings] }
}

/** The focus goal: the goal map's `Focus:` line (home/.claude/goals.md, as src/goals.mjs reads it), else goals/focus.json's "focus"; null for neither. */
function focusOf(plan) {
  const goals = plan.find(one => one.to === 'home/.claude/goals.md')
  if (goals !== undefined) {
    for (const row of goals.bytes.toString('utf8').split(/\r?\n/)) {
      const found = FOCUS_LINE.exec(row)
      if (found) return found[1] ?? null
    }
  }
  const file = plan.find(one => one.to === 'home/.claude/goals/focus.json')
  const found = file === undefined ? null : /"focus"\s*:\s*"(G\d+)"/.exec(file.bytes.toString('utf8'))
  return found ? found[1] : null
}
