// Stable local host names for HTTP services, `[<service>.]<checkout>.<org>.localhost` (`web-1.veezbot.localhost`),
// for a reverse proxy routing by Host to whatever port the service has (porlocal). git-slot only names; it never serves.
// Browsers resolve `*.localhost` to loopback by themselves, other clients need a hosts-file entry (porlocal's job).

import { basename, dirname } from 'node:path'
import { checkoutName } from './checkout.js'
import { projectConfig } from './config.js'
import { git, SlotError } from './run.js'
import type { Target } from './services.js'

/** Lower-case a-z0-9-, 63 chars at most: `TRA-SIM` -> `tra-sim`, `my-stack@code_protection` -> `my-stack-code-protection`. */
export function dnsLabel(text: string): string {
  const label = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 63)
    .replace(/-+$/, '')
  if (!label) throw new SlotError(`"${text}" gives an empty host name label`)
  return label
}

/** `git@github.com:TRA-SIM/web.git`, `https://host/group/sub/repo` -> its owner path; null for a local path remote. */
function remoteOwner(url: string): string | null {
  const path = url.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?[^/]+\/(.+)$/i)?.[1] ?? url.match(/^(?:[^@/]+@)?[^/:\\]{2,}:(?!\/\/)(.+)$/)?.[1]
  if (!path || /^file:/i.test(url)) return null
  const parts = path.replace(/\/+$/, '').split('/').slice(0, -1)
  return parts.length ? parts.join('-') : null
}

/** The repo's owner on its `origin` remote; without one, the main checkout's parent folder. */
export function checkoutOrg(main: string): string {
  let url = ''
  try {
    url = git(main, 'remote', 'get-url', 'origin')
  } catch {}
  return dnsLabel(remoteOwner(url) ?? basename(dirname(main)))
}

/** A target's host name; undefined: the service is not HTTP. A throw: the key is skipped, as for a port. */
export type HostOf = (target: Target) => string | undefined

/** The `<service>.` label is left out for the checkout's only service with a port, or one named after the repo. */
export const serviceHost: HostOf = (target) => {
  const services = projectConfig(target.path).services ?? projectConfig(target.main).services ?? {}
  const decl = services[target.service]
  if (!decl?.port) throw new SlotError(`${target.repo} declares no service "${target.service}" with a port (localDev.services)`)
  if (decl.http === false) return undefined
  const withPort = Object.values(services).filter((s) => s.port).length
  const prefix = withPort === 1 || dnsLabel(target.service) === dnsLabel(target.repo) ? '' : `${dnsLabel(target.service)}.`
  return `${prefix}${dnsLabel(checkoutName(target.repo, target.n, target.path))}.${checkoutOrg(target.main)}.localhost`
}
