// What git doesn't carry into a slot: the env files (those env.map.json lists, plus `localDev.slot.copy`), its
// `.env.local` (services.ts), then the project's setup commands (`localDev.slot.setup`, default `pnpm install` in each
// pnpm project), then its `link:` dependencies into sibling repos (linkDeps.ts).
// Values are never printed when they come from env files: those hold secrets.

import { cpSync, existsSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { Checkout } from './checkout.js'
import { projectConfig, slotConfig, readJson } from './config.js'
import { linkSiblingDeps } from './linkDeps.js'
import { git, log, sh } from './run.js'
import { applyEnv } from './services.js'

function envFiles(main: string): string[] {
  const map = readJson(join(main, 'env.map.json')) ?? {}
  return [...Object.keys(map).filter((key) => key !== '$files'), ...Object.keys(map.$files ?? {})]
}

export function setupSlot(slot: Checkout): void {
  const config = slotConfig(projectConfig(slot.main))
  for (const rel of [...envFiles(slot.main), ...(config.copy ?? [])]) {
    const from = join(slot.main, rel)
    const to = join(slot.path, rel)
    if (!existsSync(from) || existsSync(to)) continue
    log(`copying ${rel}${statSync(from).isDirectory() ? ' (folder, can take a while)' : ''}`)
    cpSync(from, to, { recursive: true })
  }

  applyEnv(slot)

  if (config.setup) for (const command of config.setup) sh(command, slot.path)
  else for (const dir of installDirs(slot.path)) sh('pnpm install', join(slot.path, dir))
  // pnpm resolved the `link:` dependencies into sibling repos from the slot's folder: pointed at the linked checkouts again.
  linkSiblingDeps(slot)
}

/**
 * The default setup's `pnpm install` folders: the root, and every nested pnpm project with its own tracked lockfile (a
 * library beside the app, outside its pnpm workspace: `server/lib`), which the root's install leaves out.
 */
export function installDirs(path: string): string[] {
  let locks: string[] = []
  try {
    locks = git(path, 'ls-files', '--', ':(glob)**/pnpm-lock.yaml').split(/\r?\n/).filter(Boolean)
  } catch {}
  const nested = locks.map((file) => posix.dirname(file)).filter((dir) => dir !== '.' && existsSync(join(path, dir, 'package.json'))).sort()
  return [...(existsSync(join(path, 'package.json')) ? [''] : []), ...nested]
}
