// A checkout's ports and links to sibling repos, declared in package.json `localDev` (config.ts), resolved into its
// `.env.local` block. Slot n: every declared port + 10 * n, the database name gets `_<n>`. `<repo>/<service>`:
// the sibling repo's main checkout, or its slot picked with `git-slot link`; `{dir:<repo>}` that checkout's folder (a script
// reading its files: a spec, a generated client). `.env` (vault) is never written.

import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Checkout } from './checkout.js'
import { projectConfig, readJson } from './config.js'
import { LOCAL_ENV, readEnv, writeBlock } from './envLocal.js'
import { linkSiblingDeps } from './linkDeps.js'
import type { HostOf } from './hosts.js'
import { checkoutPath, isSlotNumber, MAIN, repoMain } from './paths.js'
import { log as defaultLog, SlotError, type Log } from './run.js'

const PLACEHOLDER = /\{(port|url|database|dir):([^}]+)\}/g

export const slotPort = (port: number, n: number) => port + 10 * n

/** The checkout and service a `<service>` (this checkout) or `<repo>/<service>` reference points at. */
export interface Target {
  path: string
  main: string
  repo: string
  n: number | null
  service: string
}

export function refTarget(checkout: Checkout, ref: string): Target {
  const [repo, service] = ref.includes('/') ? (ref.split('/') as [string, string]) : [checkout.repo, ref]
  if (repo === checkout.repo) return { path: checkout.path, main: checkout.main, repo, n: checkout.n, service }
  const main = repoMain(checkout.main, repo)
  const n = checkout.links[repo] ?? MAIN
  return { path: checkoutPath(main, n), main, repo, n, service }
}

/** The port a service declares, the checkout's own declaration first (a branch may move a port), else its main's. */
export function declaredPort(path: string, main: string, service: string): number | undefined {
  const port = projectConfig(path).services?.[service]?.port ?? projectConfig(main).services?.[service]?.port
  return port ? Number(port) : undefined
}

/** Where a target listens; undefined or a throw: its key is skipped. */
export type PortOf = (target: Target) => number | undefined

/** git-slot's own answer: the declared port, shifted for the slot. Another tool (porlocal) passes the ports it leased. */
export const slotPortOf: PortOf = (target) => {
  if (target.n === null) throw new SlotError(`${target.path} is outside the slot layout: no port to derive`)
  if (!existsSync(target.path)) throw new SlotError(`${target.path} does not exist`)
  const port = declaredPort(target.path, target.main, target.service)
  if (!port) throw new SlotError(`${target.repo} declares no service "${target.service}" with a port (localDev.services)`)
  return slotPort(port, target.n)
}

/** Every `{port:<ref>}` / `{url:<ref>}` of the env: which key points at which service of which checkout. */
export function envRefs(checkout: Checkout, env = projectConfig(checkout.path).env ?? {}): { key: string; target: Target }[] {
  return Object.entries(env).flatMap(([key, template]) =>
    [...template.matchAll(PLACEHOLDER)].flatMap(([, kind, ref]) => {
      if (kind === 'port' || kind === 'url') return [{ key, target: refTarget(checkout, ref!) }]
      const service = kind === 'database' ? databaseRef(ref!).service : undefined
      return service ? [{ key, target: refTarget(checkout, service) }] : []
    }),
  )
}

/** `{database:<KEY>}` or `{database:<KEY>@<ref>}`: the `.env` key, and the service whose port the URL takes. */
function databaseRef(ref: string): { key: string; service?: string } {
  const at = ref.indexOf('@')
  return at < 0 ? { key: ref } : { key: ref.slice(0, at), service: ref.slice(at + 1) }
}

/**
 * The `.env` database URL for this checkout: a slot's database name gets `_<n>`; with `@<ref>` its port is that
 * service's (moved by a port supervisor when two projects declare the same one). Without `@<ref>` the main checkout
 * keeps its `.env` value (no copy of a vault value in `.env.local`): null skips the key.
 */
function resolveDatabase(checkout: Checkout, ref: string, portOf: PortOf): string | null {
  const { key, service } = databaseRef(ref)
  const slot = isSlotNumber(checkout.n)
  if (!slot && !service) return null
  const value = readEnv(join(checkout.main, '.env'))[key]
  if (!value) throw new SlotError(`no ${key} in ${join(checkout.main, '.env')}`)
  const url = new URL(value)
  if (slot) url.pathname = `${url.pathname.replace(/_\d+$/, '')}_${checkout.n}`
  if (service) {
    const port = portOf(refTarget(checkout, service))
    if (port === undefined) throw new SlotError(`no port for ${service}`)
    url.port = String(port)
  }
  return url.toString()
}

/** The folder of `repo`'s checkout this one works with: the same rule as `{url:<repo>/...}` (main, or the linked slot). */
function siblingDir(checkout: Checkout, repo: string): string {
  if (repo.includes('/')) throw new SlotError(`{dir:${repo}} takes a repo name, not a service`)
  const { path } = refTarget(checkout, `${repo}/`)
  if (!existsSync(path)) throw new SlotError(`${path} does not exist`)
  return path
}

export interface ResolvedEnv {
  values: Record<string, string>
  /** Keys holding a vault-derived value: never printed. */
  secret: string[]
  skipped: { key: string; reason: string }[]
}

/**
 * `localDev.env` of the checkout with every placeholder resolved. `hostOf` (opt-in, `serviceHost`, for a tool serving
 * host names): `{url:...}` becomes `http://<host>`, or stays `http://localhost:<port>` where it gives none.
 */
export function resolveEnv(
  checkout: Checkout,
  { env = projectConfig(checkout.path).env ?? {}, portOf = slotPortOf, hostOf }: { env?: Record<string, string>; portOf?: PortOf; hostOf?: HostOf } = {},
): ResolvedEnv {
  const result: ResolvedEnv = { values: {}, secret: [], skipped: [] }
  for (const [key, template] of Object.entries(env)) {
    try {
      let skip = false
      const value = template.replace(PLACEHOLDER, (_, kind: string, ref: string) => {
        if (kind === 'database') {
          result.secret.push(key)
          const url = resolveDatabase(checkout, ref, portOf)
          if (url === null) skip = true
          return url ?? ''
        }
        if (kind === 'dir') return siblingDir(checkout, ref)
        const target = refTarget(checkout, ref)
        const host = kind === 'url' ? hostOf?.(target) : undefined
        if (host) return `http://${host}`
        const port = portOf(target)
        if (port === undefined) throw new SlotError(`no port for ${ref}`)
        return kind === 'url' ? `http://localhost:${port}` : String(port)
      })
      if (!skip) result.values[key] = value
    } catch (err) {
      result.skipped.push({ key, reason: (err as Error).message })
    }
  }
  return result
}

/**
 * Rewrites the checkout's `.env.local` block from its declarations (after a port or link change), and points its pnpm
 * `link:` dependencies into sibling repos at the same checkouts (linkDeps.ts).
 */
export function applyEnv(checkout: Checkout, log: Log = defaultLog): ResolvedEnv {
  const resolved = resolveEnv(checkout)
  writeBlock(checkout.path, resolved.values)
  for (const [key, value] of Object.entries(resolved.values)) log(`${LOCAL_ENV}: ${key}${resolved.secret.includes(key) ? ' set' : `=${value}`}`)
  for (const { key, reason } of resolved.skipped) log(`${LOCAL_ENV}: skipped ${key}: ${reason}`)
  linkSiblingDeps(checkout, log)
  return resolved
}
