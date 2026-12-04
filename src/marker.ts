// Branch, links and last session start, in the slot's own git dir: never in the tree, gone with the worktree.
// Read by other tools (porlocal, an IDE's worktree view, my-stack's session hook): renaming or removing a field is a
// breaking change, bump MARKER_VERSION.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './run.js'

export const MARKER_FILE = 'my-stack-wt.json'
// 2: no `issue` / `title` (wt knows no tracker; a `<n>-<slug>` branch names its ticket).
export const MARKER_VERSION = 2

/** Repo name -> slot n of that sibling repo this checkout talks to (absent = its main checkout). */
export type Links = Record<string, number>

export interface Marker {
  version: number
  branch: string | null
  lastSession: string | null
  links: Links
}

const EMPTY: Marker = { version: MARKER_VERSION, branch: null, lastSession: null, links: {} }

export const markerPath = (path: string) => join(git(path, 'rev-parse', '--path-format=absolute', '--git-dir'), MARKER_FILE)

/** Any older marker reads as the current one: only its known fields are kept. */
export function readMarker(path: string): Marker {
  try {
    const { branch, lastSession, links } = { ...EMPTY, ...JSON.parse(readFileSync(markerPath(path), 'utf-8')) }
    return { version: MARKER_VERSION, branch, lastSession, links }
  } catch {
    return { ...EMPTY }
  }
}

export function writeMarker(path: string, data: Partial<Marker>): Marker {
  const marker = { ...EMPTY, ...data, version: MARKER_VERSION }
  writeFileSync(markerPath(path), `${JSON.stringify(marker, null, 2)}\n`, 'utf-8')
  return marker
}
