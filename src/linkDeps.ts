// pnpm `link:` dependencies into a sibling repo (`"@acme/server-lib": "link:../server/lib"`): written for the main
// checkouts' layout, so in a slot pnpm resolves them to `<parent>.wt/server/lib`, a folder that does not exist. Each
// one is pointed at the checkout of that repo this one works with, the same rule as `{dir:<repo>}`: the linked slot,
// else the main checkout. A junction on Windows (no admin right needed), a symlink elsewhere. `pnpm install` puts
// pnpm's own link back: `git-slot env` points it again.

import { existsSync, lstatSync, mkdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import type { Checkout } from './checkout.js'
import { readJson } from './config.js'
import { checkoutPath, MAIN, normalize, repoMain } from './paths.js'
import { git, log as defaultLog, type Log } from './run.js'

const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const

/** A `link:` dependency of one of the checkout's packages that leaves its repo for a sibling one. */
export interface SiblingDep {
  /** The package's folder in the checkout, `''` at its root. */
  dir: string
  name: string
  repo: string
  /** Where `node_modules/<name>` should point: that repo's linked checkout (or main) + the path inside it. */
  target: string
}

/** The folders of the checkout's tracked package.json files, its root first. */
export function packageDirs(path: string): string[] {
  let files: string[] = []
  try {
    files = git(path, 'ls-files', '--', 'package.json', ':(glob)**/package.json').split(/\r?\n/).filter(Boolean)
  } catch {
    return existsSync(join(path, 'package.json')) ? [''] : []
  }
  return files.map((file) => posix.dirname(file)).map((dir) => (dir === '.' ? '' : dir)).sort((a, b) => a.length - b.length || a.localeCompare(b))
}

/** Every `link:` dependency that, read from the main checkouts' layout, lands in a sibling repo. */
export function siblingDeps(checkout: Checkout): SiblingDep[] {
  const parent = dirname(checkout.main)
  return packageDirs(checkout.path).flatMap((dir) => {
    const pkg = readJson(join(checkout.path, dir, 'package.json')) ?? {}
    return DEP_FIELDS.flatMap((field) => Object.entries<string>(pkg[field] ?? {}))
      .filter(([, spec]) => typeof spec === 'string' && spec.startsWith('link:'))
      .flatMap(([name, spec]): SiblingDep[] => {
        // Resolved from the package's folder in the main checkout: what the spec means for the repo's own layout.
        const abs = resolve(checkout.main, dir, spec.slice('link:'.length)).replace(/\\/g, '/')
        if (!abs.startsWith(`${parent}/`)) return []
        const [repo, ...rest] = abs.slice(parent.length + 1).split('/')
        if (!repo || repo === checkout.repo) return [] // inside its own repo: relative, right in a slot as is
        const main = repoMain(checkout.main, repo)
        if (!existsSync(join(main, '.git'))) return []
        const base = checkoutPath(main, checkout.links[repo] ?? MAIN)
        return [{ dir, name, repo, target: normalize(join(base, ...rest)) }]
      })
  })
}

/**
 * Points each sibling `link:` dependency of an installed package (its `node_modules` there) at its target. A real
 * folder in the way (a copy, not a link) is left alone, a target missing on disk skipped: both are logged.
 */
export function linkSiblingDeps(checkout: Checkout, log: Log = defaultLog): SiblingDep[] {
  const done: SiblingDep[] = []
  // A root package not installed yet: nothing to point (and no git call, run by every `.env.local` rewrite).
  if (existsSync(join(checkout.path, 'package.json')) && !existsSync(join(checkout.path, 'node_modules'))) return done
  for (const dep of siblingDeps(checkout)) {
    const modules = join(checkout.path, dep.dir, 'node_modules')
    if (!existsSync(modules)) continue // not installed yet: the setup points it after pnpm install
    const link = join(modules, dep.name)
    const shown = `${dep.dir ? `${dep.dir}/` : ''}node_modules/${dep.name}`
    if (!existsSync(dep.target)) {
      log(`${shown}: skipped, ${dep.target} does not exist`)
      continue
    }
    let stat = null
    try {
      stat = lstatSync(link)
    } catch {}
    if (stat && !stat.isSymbolicLink()) {
      log(`${shown}: skipped, a folder, not a link`)
      continue
    }
    if (stat && normalize(link) === dep.target) continue
    if (stat) unlinkSync(link)
    mkdirSync(dirname(link), { recursive: true })
    symlinkSync(dep.target, link, 'junction')
    log(`${shown} -> ${dep.target}`)
    done.push(dep)
  }
  return done
}
