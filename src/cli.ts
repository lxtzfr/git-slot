#!/usr/bin/env node
// One slot (a long-lived worktree) per ticket worked in parallel; run from the main checkout (list, env, link: anywhere).

import { spawnSync } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkoutName, currentCheckout, type Checkout } from './checkout.js'
import { markerVersion, readMarker, writeMarker, type Links } from './marker.js'
import { isSlotNumber, MAIN, normalize, repoMain, slotPath } from './paths.js'
import { listProjects, registerProject, registryFile } from './registry.js'
import { git, log, SlotError } from './run.js'
import { applyEnv } from './services.js'
import { setupSlot } from './setup.js'
import { defaultBranch, findSlot, isClean, isFree, isMainCheckout, listSlots, listWorktrees, mainRoot, unityOpen, unnumberedSlots, type Slot } from './slots.js'

const USAGE = `usage:
  git-slot new <branch> [--slot | --new-slot] [--link <checkout>,..]
  git-slot new [<branch>] --repos <repo>[=<branch>],<repo>[=<branch>][,..] [--slot | --new-slot]   (from the workspace repo: one checkout per repo, linked)
    the main checkout takes the branch when free (default branch, clean, Unity closed); --slot: a free slot, --new-slot: create one
  git-slot new --new-slot   (no branch: creates a free slot, set up, for a ticket picked later)
  git-slot list | git-slot setup <slot> | git-slot done <slot> | git-slot free <slot> | git-slot remove <slot> [--force]
  git-slot env | git-slot link [<repo>-<n> | <repo>]...   (the checkout it runs in)
  git-slot renumber   (once, from the main checkout: slots numbered before v7, <repo>-2 first, become <repo>-1...)
  git-slot register [<dir>...] | git-slot projects   (every command registers its repo in ~/.git-slot/projects.json; this adds one by hand, lists them)`

// pnpm runs a script from the package root: INIT_CWD is where the user typed it.
const cwd = normalize(process.env.INIT_CWD || process.cwd())

interface Opts {
  _: string[]
  [flag: string]: string | boolean | string[] | undefined
}

function parse(args: string[]): Opts {
  const opts: Opts = { _: [] }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--force' || arg === '--slot' || arg === '--new-slot') opts[arg.slice(2)] = true
    else if (arg.startsWith('--')) opts[arg.slice(2)] = args[++i]
    else opts._.push(arg)
  }
  return opts
}

const str = (value: unknown) => (typeof value === 'string' ? value : undefined)

function requireMain(): string {
  const main = mainRoot(cwd)
  if (!isMainCheckout(cwd)) throw new SlotError(`run it from the main checkout (${main}), not from a slot`)
  return main
}

function requireSlot(main: string, name: string | undefined): Slot {
  const slot = name ? findSlot(main, name) : undefined
  if (!slot) throw new SlotError(`unknown slot "${name ?? ''}": ${listSlots(main).map((s) => s.name).join(', ') || 'none yet'}`)
  return slot
}

// A pre-v7 slot read with v7's numbering is off by one (ports, database, links): nothing acts on it before it is renumbered.
function requireNumbered(main: string): void {
  const old = unnumberedSlots(main)
  if (old.length) throw new SlotError(`${old.map((s) => s.name).join(', ')} still numbered from 2 (git-slot < 7): run \`git-slot renumber\` from ${main} first (Unity and their dev servers closed)`)
}

const asCheckout = (main: string, slot: Slot, links: Links): Checkout => ({ path: slot.path, main, repo: basename(main), n: slot.n, name: slot.name, links })

/** `server-1` -> server's slot 1, `server` (or `server-0`) -> its main checkout (the default, so no entry). Throws on a missing one. */
function parseLinks(main: string, args: string[], links: Links = {}): Links {
  const next = { ...links }
  for (const arg of args.flatMap((a) => a.split(','))) {
    const [, repo, n] = arg.match(/^(.+?)(?:-(\d+))?$/)!
    const target = repoMain(main, repo!)
    if (!existsSync(target)) throw new SlotError(`no checkout of ${repo} at ${target}`)
    requireNumbered(target)
    if (!n || Number(n) === MAIN) delete next[repo!]
    else if (!existsSync(slotPath(target, Number(n)))) throw new SlotError(`no slot ${arg} at ${slotPath(target, Number(n))}`)
    else next[repo!] = Number(n)
  }
  return next
}

const describeLinks = (links: Links) =>
  Object.entries(links)
    .map(([repo, n]) => `${repo}-${n}`)
    .join(', ')

/** A branch: reuse it (local or pushed) when it exists, else start it from the default branch. */
function checkoutBranch(path: string, branch: string, base: string): void {
  if (git(path, 'branch', '--list', branch)) git(path, 'switch', branch)
  else if (git(path, 'ls-remote', '--heads', 'origin', branch)) git(path, 'switch', '-c', branch, '--track', `origin/${branch}`)
  else git(path, 'switch', '-c', branch, startPoint(path, base))
}

// The local default branch when it is ahead of origin's: a branch from origin's tip missed the commits landed but not
// pushed yet (the next change to the same files then had to be rebased by hand). Behind or diverged: origin's.
function startPoint(path: string, base: string): string {
  const remote = `origin/${base}`
  let behind: number, ahead: number
  try {
    ;[behind, ahead] = git(path, 'rev-list', '--left-right', '--count', `${remote}...${base}`).split(/\s+/).map(Number) as [number, number]
  } catch {
    return remote // no local default branch
  }
  if (!ahead || behind) return remote
  log(`starting from the local ${base}: ${ahead} commit(s) not pushed yet`)
  return base
}

/** Where a branch goes: the main checkout when it is free, else a slot, only when asked (`--slot` / `--new-slot`). */
type Target = { kind: 'main' } | { kind: 'slot'; slot: Slot } | { kind: 'new' }

/** Why the main checkout can't take a branch (another branch, uncommitted work, Unity open), or null when it is free. */
function mainBusy(main: string, base: string): string | null {
  const branch = git(main, 'branch', '--show-current')
  if (branch !== base) return `on ${branch || 'a detached HEAD'}`
  if (!isClean(main)) return 'uncommitted changes'
  if (unityOpen(main)) return 'open in Unity'
  return null
}

// Main checkout first: a slot costs disk (Unity Library), a database, an IDE / Unity Hub entry, so it is the user's
// call. Checked before anything moves, so a refusal leaves nothing behind.
function pickTarget(main: string, opts: Opts): Target {
  const slots = listSlots(main)
  if (!opts.slot && !opts['new-slot']) {
    const busy = mainBusy(main, defaultBranch(main))
    if (!busy) return { kind: 'main' }
    throw new SlotError(`main checkout ${main} busy (${busy}): ask the user, then pass --slot (a free slot) or --new-slot (create one)`)
  }
  const slot = slots.find(isFree)
  if (slot) return { kind: 'slot', slot }
  if (opts['new-slot']) return { kind: 'new' }
  if (slots.length) cmdList()
  throw new SlotError('no free slot: free one (git-slot free <slot> / git-slot done <slot>) or create one with --new-slot (ask the user first)')
}

/** A branch name git accepts (`22-localization`, `fix/login`); the tracker that numbered it is the caller's business. */
function requireBranch(branch: string | undefined, usage: string): string {
  if (!branch) throw new SlotError(usage)
  try {
    git(cwd, 'check-ref-format', '--branch', branch)
  } catch {
    throw new SlotError(`"${branch}" is not a valid branch name`)
  }
  return branch
}

/**
 * From the workspace repo (the repos beside it, or its sub-folders): each repo's own `git-slot new` (its setup, its checkout), each
 * linked to the previous ones (links go both ways). `server=22-x,web=13-x`: a branch per repo (each tracker numbers
 * its own); a bare repo takes the branch given as the argument.
 */
// Sub-folder first (repos kept inside the workspace repo), else the sibling (`<parent>/workspace`, `<parent>/server`).
// A path (`../server`, the workaround before v7.1) resolves from the workspace repo: its folder names the repo.
function workspaceRepo(main: string, entry: string): { repo: string; path: string } {
  if (/[\\/]/.test(entry)) {
    const path = normalize(resolve(main, entry))
    return { repo: basename(path), path }
  }
  const inside = normalize(join(main, entry))
  return { repo: entry, path: existsSync(join(inside, '.git')) ? inside : repoMain(main, entry) }
}

function cmdNewAcross(opts: Opts): void {
  const main = requireMain()
  const usage = 'usage: git-slot new [<branch>] --repos <repo>[=<branch>],<repo>[=<branch>][,..]   (run from the workspace repo)'
  const parts = str(opts.repos)!.split(',').map((r) => r.trim()).filter(Boolean).map((entry) => {
    const [name, own] = entry.split('=') as [string, string | undefined]
    return { ...workspaceRepo(main, name), branch: requireBranch(own ?? opts._[0], usage) }
  })
  if (parts.length < 2) throw new SlotError(usage)
  for (const part of parts) if (!existsSync(join(part.path, '.git'))) throw new SlotError(`${part.repo}: no git repo at ${part.path}`)
  // Every repo checked before the first one moves: a busy checkout leaves nothing half done.
  for (const part of parts) {
    git(part.path, 'fetch', '--quiet', 'origin')
    pickTarget(part.path, opts)
  }
  const checkouts: string[] = []
  for (const part of parts) {
    console.log('')
    log(`${part.repo}: ${part.branch}${checkouts.length ? `, linked to ${checkouts.join(', ')}` : ''}`)
    const flags = [...(opts.slot ? ['--slot'] : []), ...(opts['new-slot'] ? ['--new-slot'] : []), ...(checkouts.length ? ['--link', checkouts.join(',')] : [])]
    // INIT_CWD wins over cwd: point it at the sub-repo.
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'new', part.branch, ...flags], { cwd: part.path, stdio: 'inherit', env: { ...process.env, INIT_CWD: part.path } })
    if (r.status !== 0) throw new SlotError(`${part.repo}: git-slot new failed`)
    const worktree = listWorktrees(part.path).find((w) => w.branch === part.branch)!
    checkouts.push(checkoutName(part.repo, worktree.n, worktree.path))
  }
  console.log('')
  log(`${checkouts.join(', ')} linked to each other; one session per checkout (its /rename above)`)
}

/** The next slot number's worktree, detached on origin's default branch (fetched by the caller). */
function createSlot(main: string, base: string): Slot {
  const n = Math.max(MAIN, ...listSlots(main).map((s) => s.n)) + 1
  const path = slotPath(main, n)
  const slot = { n, name: basename(path), path, branch: null }
  log(`creating ${slot.name} at ${slot.path}`)
  git(main, 'worktree', 'add', '--detach', slot.path, `origin/${base}`)
  return slot
}

/** `new --new-slot` without a branch: a slot ready ahead of its ticket (a Unity Library copy takes long), free as after `free`. */
function cmdNewFree(): void {
  const main = requireMain()
  git(main, 'fetch', '--quiet', 'origin')
  const slot = createSlot(main, defaultBranch(main))
  writeMarker(slot.path, {})
  const checkout = asCheckout(main, slot, {})
  setupSlot(checkout)
  console.log('')
  log(`${slot.name} is free: \`git-slot new <branch> --slot\` puts a ticket in it`)
  console.log(`  open:    code "${slot.path}"`)
  if (existsSync(join(slot.path, 'Assets'))) console.log(`  Unity:   add "${slot.path}" to Unity Hub once (its path never changes)`)
}

function cmdNew(opts: Opts): void {
  if (opts.repos) return cmdNewAcross(opts)
  if (!opts._[0] && opts['new-slot'] && !opts.link) return cmdNewFree()
  const main = requireMain()
  const branch = requireBranch(opts._[0], 'usage: git-slot new <branch> [--slot | --new-slot] [--link <checkout>,..], or git-slot new --new-slot (a free slot, no branch)')
  const base = defaultBranch(main)
  git(main, 'fetch', '--quiet', 'origin')
  const taken = listWorktrees(main).find((w) => w.branch === branch)
  if (taken) throw new SlotError(`${branch} is already in ${taken.name}`)
  const target = pickTarget(main, opts)
  const links = parseLinks(main, opts.link ? [str(opts.link)!] : [])

  let checkout: Checkout
  if (target.kind === 'main') {
    log(`main checkout is free: ${branch} goes there`)
    checkoutBranch(main, branch, base)
    checkout = { path: main, main, repo: basename(main), n: MAIN, name: basename(main), links }
    writeMarker(main, { ...readMarker(main), branch, links })
    applyEnv(checkout)
  } else {
    let slot: Slot
    if (target.kind === 'new') slot = createSlot(main, base)
    else {
      slot = target.slot
      log(`reusing ${slot.name}`)
    }
    checkoutBranch(slot.path, branch, base)
    writeMarker(slot.path, { branch, links })
    checkout = asCheckout(main, slot, links)
    setupSlot(checkout)
  }
  linkBack(checkout, {}, links)

  // `<n>-<slug>` names a ticket's branch: `<checkout> #<n> <slug>`, else `<checkout> <branch>`.
  const ticket = /^(\d+)-(.+)$/.exec(branch)
  console.log('')
  log(`${checkout.name} is on ${branch}`)
  if (target.kind !== 'main') console.log(`  open:    code "${checkout.path}"   (then start the branch's Claude session there)`)
  console.log(`  /rename: ${ticket ? `${checkout.name} #${ticket[1]} ${ticket[2]}` : `${checkout.name} ${branch}`}`)
  if (target.kind === 'new' && existsSync(join(checkout.path, 'Assets'))) console.log(`  Unity:   add "${checkout.path}" to Unity Hub once (its path never changes)`)
}

function cmdList(): void {
  const main = mainRoot(cwd)
  const slots = listSlots(main)
  if (slots.length === 0) return log(`no slot yet for ${main}`)
  const old = unnumberedSlots(main)
  if (old.length) log(`${old.map((s) => s.name).join(', ')} still numbered from 2: run \`git-slot renumber\` from ${main}`)
  const rows = slots.map((slot) => {
    const marker = readMarker(slot.path)
    const state = unityOpen(slot.path) ? 'unity open' : isClean(slot.path) ? 'clean' : 'dirty'
    const last = marker.lastSession ? new Date(marker.lastSession).toLocaleString() : ''
    return [slot.name, slot.branch ?? '(free)', state, describeLinks(marker.links), last]
  })
  const head = ['slot', 'branch', 'state', 'links', 'last session']
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)))
  for (const row of [head, ...rows]) console.log(row.map((cell, i) => cell.padEnd(widths[i]!)).join('  ').trimEnd())
}

function cmdSetup(opts: Opts): void {
  const main = mainRoot(cwd)
  const slot = requireSlot(main, opts._[0])
  setupSlot(asCheckout(main, slot, readMarker(slot.path).links))
}

/** Rewrites this checkout's `.env.local` (after a port or link change, or once in the main checkout). */
function cmdEnv(): void {
  applyEnv(currentCheckout(cwd))
}

function setLinks(checkout: Checkout, links: Links): void {
  writeMarker(checkout.path, { ...readMarker(checkout.path), links })
  log(`${checkout.name} links: ${describeLinks(links) || 'none (main checkouts)'}`)
  applyEnv({ ...checkout, links })
}

/**
 * Points this checkout's `{url:<repo>/...}` at another repo's slot, and that slot back at this checkout (a ticket over
 * 2 repos talks both ways: web -> api, api -> web URL). Links last until the slot is freed.
 */
function cmdLink(opts: Opts): void {
  const checkout = currentCheckout(cwd)
  if (opts._.length === 0) return log(`${checkout.name} links: ${describeLinks(checkout.links) || 'none (main checkouts)'}`)
  const links = parseLinks(checkout.main, opts._, checkout.links)
  setLinks(checkout, links)
  linkBack(checkout, checkout.links, links)
  log('restart the services that read these keys')
}

/**
 * The slots `from` no longer links drop their link back, the ones `to` links point back at the checkout (main
 * checkouts hold no entry). A slot missing on disk (removed) is skipped.
 */
function linkBack(checkout: Checkout, from: Links, to: Links): void {
  for (const other of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (from[other] === to[other]) continue
    for (const [n, back] of [[from[other], null], [to[other], checkout.n]] as const) {
      const path = isSlotNumber(n) ? slotPath(repoMain(checkout.main, other), n) : null
      if (!path || !existsSync(path)) continue
      const target = currentCheckout(path)
      const next = { ...target.links }
      if (isSlotNumber(back)) next[checkout.repo] = back
      else delete next[checkout.repo]
      setLinks(target, next)
    }
  }
}

/** Back to free: no ticket, no links (the slots it was linked with point at the main checkout again). */
function releaseSlot(main: string, slot: Slot): void {
  const marker = readMarker(slot.path)
  writeMarker(slot.path, { lastSession: marker.lastSession })
  const checkout = asCheckout(main, slot, {})
  linkBack(checkout, marker.links, {})
  applyEnv(checkout)
}

function requireIdle(slot: Slot): void {
  if (!isClean(slot.path)) throw new SlotError(`${slot.name} has uncommitted changes: commit them first`)
  if (unityOpen(slot.path)) throw new SlotError(`${slot.name} is open in Unity: close it first`)
}

function cmdDone(opts: Opts): void {
  const main = requireMain()
  const slot = requireSlot(main, opts._[0])
  const { branch } = slot
  if (!branch) throw new SlotError(`${slot.name} has no branch: nothing to merge`)
  requireIdle(slot)
  const base = defaultBranch(main)
  // The ticket number prefixes every commit of the branch (`<n>-<slug>`), the merge included; none: git's own subject.
  const ticket = /^(\d+)-/.exec(branch)?.[1]

  // Merged in the slot, onto origin's tip, never in the main checkout: another session often holds it (another branch,
  // uncommitted work), and a conflict stays in the slot instead of leaving that checkout mid-merge
  git(slot.path, 'fetch', '--quiet', 'origin')
  git(slot.path, 'switch', '--quiet', '--detach', `origin/${base}`)
  // One commit lands by fast-forward (no merge commit around a single change), several with a merge commit grouping them.
  // The branch's own commits: one started from a local base ahead of origin carries its unpushed commits, pushed too
  const own = ['rev-list', '--count', branch, '--not', `origin/${base}`, ...(git(slot.path, 'branch', '--list', base) ? [base] : [])]
  const single = git(slot.path, ...own) === '1'
  const carried = Number(git(slot.path, 'rev-list', '--count', `origin/${base}..${branch}`)) - Number(git(slot.path, ...own))
  if (carried) log(`${branch} also carries ${carried} commit(s) of the local ${base} not pushed yet: pushed with it`)
  log(`merging ${branch} into ${base} (${single ? '--ff-only' : '--no-ff'})`)
  // What lands carries `Closes #<n>`: without it the tracker leaves the ticket open once merged.
  const closes = ticket ? `Closes #${ticket}` : null
  let amended = false
  try {
    if (single) {
      git(slot.path, 'merge', '--ff-only', branch)
      const message = git(slot.path, 'log', '-1', '--format=%B')
      if (closes && !new RegExp(`\\b(close[sd]?|fix(e[sd])?|resolve[sd]?) #${ticket}\\b`, 'i').test(message)) {
        log(`adding "${closes}" to the last commit of ${branch}`)
        git(slot.path, 'commit', '--amend', '--quiet', '-m', `${message.trimEnd()}\n\n${closes}`)
        amended = true
      }
    } else git(slot.path, 'merge', '--no-ff', branch, '-m', `${ticket ? `#${ticket}: ` : ''}Merge branch '${branch}'`, ...(closes ? ['-m', closes] : []))
    git(slot.path, 'push', '--quiet', 'origin', `HEAD:${base}`)
  } catch (err) {
    backToBranch(slot.path, branch)
    throw new SlotError(`${branch} not merged (${(err as Error).message}): rebase it on origin/${base} in ${slot.name}, then git-slot done again`)
  }
  // The amended commit replaced the branch's own, so `-d` would see the branch as unmerged.
  git(slot.path, 'branch', amended ? '-D' : '-d', branch)
  if (git(main, 'ls-remote', '--heads', 'origin', branch)) git(main, 'push', '--quiet', 'origin', '--delete', branch)
  updateMain(main, base)
  releaseSlot(main, slot)
  log(`${branch} merged and pushed, ${slot.name} is free`)
}

// A failed merge or push: the slot goes back to its branch as it was, the local merge commit (if any) dropped
function backToBranch(path: string, branch: string): void {
  try {
    git(path, 'merge', '--abort')
  } catch {
    // no merge in progress: the merge went through, the push failed
  }
  git(path, 'switch', '--quiet', '--discard-changes', branch)
}

// The main checkout follows only when it sits on the default branch and can fast-forward: another branch or
// uncommitted work in the way is someone else's, left alone
function updateMain(main: string, base: string): void {
  const current = git(main, 'branch', '--show-current')
  if (current !== base) {
    log(`main checkout on ${current || 'a detached HEAD'}: not updated`)
    return
  }
  try {
    git(main, 'pull', '--quiet', '--ff-only')
  } catch (err) {
    log(`main checkout not updated (${(err as Error).message}): pull it once free`)
  }
}

/** Parks a ticket without merging it: the branch stays (local and pushed), the slot goes back to the default branch. */
function cmdFree(opts: Opts): void {
  const main = requireMain()
  const slot = requireSlot(main, opts._[0])
  if (!slot.branch) throw new SlotError(`${slot.name} is already free`)
  requireIdle(slot)
  git(slot.path, 'fetch', '--quiet', 'origin')
  git(slot.path, 'switch', '--detach', `origin/${defaultBranch(main)}`)
  releaseSlot(main, slot)
  log(`${slot.name} is free (branch ${slot.branch} kept: \`git-slot new ${slot.branch} --slot\` takes it back)`)
}

function cmdRemove(opts: Opts): void {
  const main = requireMain()
  const slot = requireSlot(main, opts._[0])
  if (unityOpen(slot.path)) throw new SlotError(`${slot.name} is open in Unity: close it first`)
  linkBack(asCheckout(main, slot, {}), readMarker(slot.path).links, {})
  git(main, 'worktree', 'remove', ...(opts.force ? ['--force'] : []), slot.path)
  log(`${slot.name} removed${slot.branch ? ` (branch ${slot.branch} kept)` : ''}`)
}

/**
 * Once per repo after the move to v7 (the main checkout became 0): `<repo>-<n>` moves to `<repo>-<n-1>`, lowest first,
 * so each keeps its ports (10 * (n - 1) then, 10 * n now), then is set up again: its database becomes `_<n-1>` (the
 * old one is left as is).
 */
function cmdRenumber(): void {
  const main = requireMain()
  const old = unnumberedSlots(main).sort((a, b) => a.n - b.n)
  const mainOld = (markerVersion(main) ?? 3) < 3
  if (!old.length && !mainOld) return log(`${basename(main)}: nothing to renumber`)
  for (const slot of old) if (unityOpen(slot.path)) throw new SlotError(`${slot.name} is open in Unity: close it first`)
  const moved: Checkout[] = []
  for (const slot of old) {
    const marker = readMarker(slot.path)
    const n = slot.n - 1
    const path = slotPath(main, n)
    if (existsSync(path)) throw new SlotError(`${path} already exists: ${slot.name} not moved`)
    log(`moving ${slot.name} to ${basename(path)}`)
    try {
      git(main, 'worktree', 'move', slot.path, path)
    } catch (err) {
      throw new SlotError(`${slot.name} not moved (${(err as Error).message}): stop what runs in it (dev servers, IDE terminals), then renumber again`)
    }
    writeMarker(path, marker)
    // node_modules holds absolute paths: pnpm wants to purge it after a move and, without a TTY, aborts the setup instead.
    if (existsSync(join(path, 'node_modules'))) {
      log(`${basename(path)}: removing node_modules (stale after the move, reinstalled by the setup)`)
      rmSync(join(path, 'node_modules'), { recursive: true, force: true })
    }
    moved.push({ path, main, repo: basename(main), n, name: basename(path), links: marker.links })
  }
  if (mainOld) writeMarker(main, readMarker(main))
  applyEnv(currentCheckout(main))
  for (const checkout of moved) setupSlot(checkout)
  // The other end of a link: its `.env.local` names this repo's checkouts (`{dir:...}`), rewritten once its own repo is renumbered.
  for (const repo of new Set(moved.flatMap((c) => Object.keys(c.links)))) {
    const other = repoMain(main, repo)
    if (unnumberedSlots(other).length) log(`${repo}: renumber it too (\`git-slot renumber\` from ${other})`)
    else for (const c of moved) if (isSlotNumber(c.links[repo]) && existsSync(slotPath(other, c.links[repo]))) applyEnv(currentCheckout(slotPath(other, c.links[repo])))
  }
  for (const c of moved) {
    console.log(`  ${c.name}: ${c.path}  (reopen it in the IDE${existsSync(join(c.path, 'Assets')) ? ', re-add it to Unity Hub' : ''})`)
  }
}

function cmdRegister(opts: Opts): void {
  for (const dir of opts._.length ? opts._ : [cwd]) {
    const main = mainRoot(normalize(dir))
    registerProject(main)
    log(`registered ${main}`)
  }
}

function cmdProjects(): void {
  const projects = listProjects()
  if (!projects.length) return log(`no project yet (${registryFile()})`)
  for (const p of projects) console.log(`${p.path}  ${new Date(p.lastSeen).toLocaleString()}`)
}

const commands: Record<string, (opts: Opts) => void> = { register: cmdRegister, projects: cmdProjects, new: cmdNew, list: cmdList, setup: cmdSetup, env: cmdEnv, link: cmdLink, done: cmdDone, free: cmdFree, remove: cmdRemove, renumber: cmdRenumber }
const UNGUARDED = new Set(['register', 'projects', 'list', 'renumber'])

const [command, ...rest] = process.argv.slice(2)
if (!command || command === '--help' || command === '-h') {
  console.log(USAGE)
} else if (!commands[command]) {
  console.error(`[git-slot] unknown command "${command}"\n${USAGE}`)
  process.exit(1)
} else {
  try {
    // Automatic: whatever git-slot runs for, its repo joins the user's map (a folder outside git, or a failed write: skipped).
    if (command !== 'register' && command !== 'projects') {
      try {
        registerProject(mainRoot(cwd))
      } catch {}
    }
    if (!UNGUARDED.has(command)) {
      let main: string | null = null
      try {
        main = mainRoot(cwd)
      } catch {} // a folder outside git: no slot to check
      if (main) requireNumbered(main)
    }
    commands[command](parse(rest))
  } catch (err) {
    if (!(err instanceof SlotError)) throw err
    console.error(`[git-slot] ${err.message}`)
    process.exit(1)
  }
}
