// Chat 1's go, kept on the board (src/work/goliveGo.mjs): records that a reviewed board branch may be landed by the go-live line at a
// head, or takes such a go back. Run in the board checkout; writes data/golive-gos.json; prints one line; exit 0 ok, 1 refused, 2 a
// wrong call. Workers never run it (roles/worker.md): chat 1 does, once its review and the tests are done.
//
//   node tools/go.mjs <branch> <head> --by "chat 1" [--step B<n>]
//   node tools/go.mjs <branch> <head> --by "chat 1" --withdraw
//
// The head must be on origin at that branch (git ls-remote): a go for a head nobody pushed is refused.
import { execFile } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { goFileOf, readGos, withGo, withWithdrawn, writeGos } from '../src/work/goliveGo.mjs'

const HERE = dirname(dirname(fileURLToPath(import.meta.url)))

function options(args) {
  const words = []
  const found = {}
  for (let at = 0; at < args.length; at += 1) {
    if (args[at] === '--withdraw') found.withdraw = true
    else if (args[at].startsWith('--')) { found[args[at].slice(2)] = args[at + 1] ?? ''; at += 1 }
    else words.push(args[at])
  }
  return { words, found }
}

const git = (args, cwd) => new Promise(done => execFile('git', args, { cwd, windowsHide: true, encoding: 'utf8', timeout: 30_000 }, (error, out, err) => done({ code: error ? (error.code ?? 1) : 0, out: String(out ?? '').trim(), err: String(err ?? '').trim() })))

export async function recordGo({ branch, head, by, step = null, withdraw = false, now = Date.now(), dataDir = join(HERE, 'data'), lsRemote = async b => git(['ls-remote', 'origin', `refs/heads/${b}`], HERE) }) {
  if (typeof branch !== 'string' || !/^[A-Za-z0-9._][A-Za-z0-9._/-]*$/.test(branch)) return { ok: false, code: 2, line: `name the branch: got "${branch}"` }
  if (typeof head !== 'string' || !/^[0-9a-f]{7,40}$/i.test(head)) return { ok: false, code: 2, line: `name the head (7 to 40 hex characters): got "${head}"` }
  if (typeof by !== 'string' || by.trim() === '') return { ok: false, code: 2, line: 'say who records it: --by "chat 1"' }
  const file = goFileOf(dataDir)
  const gos = await readGos(file)
  if (withdraw) {
    const { gos: next, found } = withWithdrawn(gos, { branch, head, by, at: now })
    if (!found) return { ok: false, code: 1, line: `no go stands for ${branch} at ${head.slice(0, 8)}` }
    await mkdir(dataDir, { recursive: true })
    await writeGos(file, next)
    return { ok: true, code: 0, line: `the go for ${branch} at ${head.slice(0, 8)} is taken back by ${by}; an item of the line that waited on it is held again` }
  }
  const listed = await lsRemote(branch)
  if (listed.code !== 0) return { ok: false, code: 1, line: `origin could not be read: ${listed.err || listed.out || `code ${listed.code}`}` }
  const remote = (listed.out.split(/\s+/)[0] ?? '').toLowerCase()
  if (remote === '') return { ok: false, code: 1, line: `${branch} is not on origin: push it first` }
  if (!remote.startsWith(head.toLowerCase())) return { ok: false, code: 1, line: `origin has ${branch} at ${remote.slice(0, 8)}, not ${head.slice(0, 8)}: a go names the head that is pushed` }
  await mkdir(dataDir, { recursive: true })
  await writeGos(file, withGo(gos, { branch, head: remote, by, at: now, step }))
  return { ok: true, code: 0, line: `go recorded: ${branch} at ${remote.slice(0, 8)} by ${by}${step ? ` for ${step}` : ''}; the line lands it (that head, or clean merges of main on it) as soon as it is first and free` }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1].replace(/\\/g, '/').replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`) || process.argv[1]?.endsWith('go.mjs')) {
  const { words, found } = options(process.argv.slice(2))
  const result = await recordGo({ branch: words[0], head: words[1], by: found.by, step: found.step ?? null, withdraw: found.withdraw === true })
  console.log(result.line)
  process.exit(result.code)
}
