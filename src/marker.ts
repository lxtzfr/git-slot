// Branch, links and last session start, in the slot's own git dir: never in the tree, gone with the worktree.
// Read by other tools (porlocal, an IDE's worktree view, my-stack's session hook): renaming or removing a field is a
// breaking change, bump MARKER_VERSION.

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './run.js'

export const MARKER_FILE = 'git-slot.json'
/** Its name before v5: still read, removed on the next write. */
export const LEGACY_MARKER_FILE = 'my-stack-wt.json'
// 2: no `issue` / `title` (git-slot knows no tracker; a `<n>-<slug>` branch names its ticket).
// 3: slots count from 1, the main checkout being 0 (links of an older marker read shifted down by one).
export const MARKER_VERSION = 3

/** Repo name -> slot n (>= 1) of that sibling repo this checkout talks to (absent = its main checkout). */
export type Links = Record<string, number>

export interface Marker {
  version: number
  branch: string | null
  lastSession: string | null
  links: Links
}

const EMPTY: Marker = { version: MARKER_VERSION, branch: null, lastSession: null, links: {} }

const gitDir = (path: string) => git(path, 'rev-parse', '--path-format=absolute', '--git-dir')
export const markerPath = (path: string) => join(gitDir(path), MARKER_FILE)

function readRaw(path: string): Record<string, unknown> | null {
  try {
    const dir = gitDir(path)
    const file = [MARKER_FILE, LEGACY_MARKER_FILE].map((name) => join(dir, name)).find((p) => existsSync(p))
    return file ? { version: 1, ...JSON.parse(readFileSync(file, 'utf-8')) } : null
  } catch {
    return null
  }
}

/** The version the marker was written with, null without one: a slot below 3 is still numbered from 2. */
export function markerVersion(path: string): number | null {
  const raw = readRaw(path)
  return raw ? Number(raw.version) : null
}

/** Any older marker reads as the current one: only its known fields are kept, its links renumbered. */
export function readMarker(path: string): Marker {
  const raw = readRaw(path)
  if (!raw) return { ...EMPTY }
  const { branch, lastSession, links } = { ...EMPTY, ...raw } as Marker
  const shift = Number(raw.version) < 3 ? 1 : 0
  return { version: MARKER_VERSION, branch, lastSession, links: Object.fromEntries(Object.entries(links).map(([repo, n]) => [repo, n - shift])) }
}

export function writeMarker(path: string, data: Partial<Marker>): Marker {
  const marker = { ...EMPTY, ...data, version: MARKER_VERSION }
  const dir = gitDir(path)
  writeFileSync(join(dir, MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, 'utf-8')
  rmSync(join(dir, LEGACY_MARKER_FILE), { force: true })
  return marker
}
