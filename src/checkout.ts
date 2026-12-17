import { basename } from 'node:path'
import { readMarker, type Links } from './marker.js'
import { MAIN, normalize, slotNumber } from './paths.js'
import { git, SlotError } from './run.js'
import { mainRoot } from './slots.js'

/** A repo's main checkout (n = MAIN, 0) or one of its slots (n >= 1); n = null for a worktree outside the slot layout. */
export interface Checkout {
  path: string
  main: string
  repo: string
  n: number | null
  /** `server`, `server-1`, `server@<folder>` outside the layout. */
  name: string
  links: Links
}

export const checkoutName = (repo: string, n: number | null, path: string) => (n === MAIN ? repo : n !== null ? `${repo}-${n}` : `${repo}@${basename(path)}`)

/** The checkout `cwd` is in; a folder outside git is its own main checkout. */
export function resolveCheckout(cwd: string): Checkout {
  let top: string | null = null
  try {
    top = git(cwd, 'rev-parse', '--show-toplevel')
  } catch {}
  const path = normalize(top ?? cwd)
  const main = top ? mainRoot(path) : path
  const repo = basename(main)
  const n = path === main ? MAIN : slotNumber(main, path)
  return { path, main, repo, n, name: checkoutName(repo, n, path), links: top ? readMarker(path).links : {} }
}

/** Same, for a command that needs the slot layout (its ports, its links). */
export function currentCheckout(cwd: string): Checkout & { n: number } {
  const checkout = resolveCheckout(cwd)
  if (checkout.n === null) throw new SlotError(`${checkout.path} is neither the main checkout ${checkout.main} nor one of its slots`)
  return checkout as Checkout & { n: number }
}
