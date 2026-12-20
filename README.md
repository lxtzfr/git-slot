# Git Slot

Worktree slots for multi-repo development: work on several tickets in parallel, each in its own long-lived
git worktree with its own ports, and point the repos of a ticket at each other through `.env.local`.

**[gitslot.lxtz.fr](https://gitslot.lxtz.fr)**: a tour of a real run.

```
C:/src/acme/server         main checkout (slot 0)    api on 3001
C:/src/acme/web            main checkout (slot 0)    web on 4100, API_URL=http://localhost:3001
C:/src/acme.wt/server-1    slot 1, branch 12-login   api on 3011
C:/src/acme.wt/web-1       slot 1, branch 12-login   web on 4110, API_URL=http://localhost:3011 (linked)
```

A slot's path never changes: its IDE window, Unity Hub entry and caches stay valid from one ticket to the next. The
branch carries the ticket.

## Install

Node 22+, pnpm, `git`. No tracker: issues (GitHub, GitLab, any) stay the caller's job.

```sh
pnpm add -D github:lxtzfr/git-slot#v6.1.0
```

pnpm builds it on install (TypeScript): allow that in `package.json` (or `allowBuilds` in `pnpm-workspace.yaml`):

```json
"pnpm": { "onlyBuiltDependencies": ["@lxtzfr/git-slot"] }
```

Then add `"git-slot": "git-slot"` to `scripts` and run it as `pnpm git-slot <command>` (before v5: `wt`).

## Claude Code skill

The package ships `skills/git-slot/SKILL.md`, the commands and config for a Claude Code session, at the installed
version: link it into `.claude/skills/` or `~/.claude/skills/` (my-stack does it for its projects).

## Commands

| Command | Does |
|---------|------|
| `git-slot new <branch>` | Puts the branch on the main checkout when it is free (default branch, clean, Unity closed): the existing branch (local or pushed), else a new one from the default branch (the local one when it is ahead of origin's: commits landed, not pushed yet); busy, it stops and asks for `--slot` / `--new-slot`. git-slot knows no tracker: name the branch after your ticket (`22-login`), it reads `<n>-<slug>` for the merge message and the session name |
| `git-slot new ... --slot` | Takes the first free slot instead of the main checkout, and sets it up |
| `git-slot new ... --new-slot` | Same, creating a slot when none is free (never implicit: a slot costs disk and setup) |
| `git-slot new --new-slot` | No branch: creates the next slot, detached on the default branch, set up and free (as after `free`): ready ahead of its ticket when the setup takes long (a Unity `Library` copy); `new <branch> --slot` then takes it |
| `git-slot new ... --link server-1` | Links the branch's checkout to another repo's slot, both ways |
| `git-slot new --repos server=22-login,web=13-login` | From a workspace repo, the repos beside it or inside it (a name, or a path from it: `../server`): one checkout per repo, its own branch (`git-slot new <branch> --repos server,web`: the same in each), all linked; every repo is checked before any moves |
| `git-slot list` | Slots, branch, clean / dirty, links, last session |
| `git-slot setup <slot>` | Copies the missing env files again, rewrites `.env.local`, runs the setup commands |
| `git-slot env` | Rewrites this checkout's `.env.local` block (after a port or link change) and points its pnpm `link:` deps into sibling repos again (after a `pnpm install`) |
| `git-slot link [<repo>-<n> \| <repo>]...` | Shows or changes this checkout's links (`<repo>` alone: back to its main checkout) |
| `git-slot free <slot>` | Parks the ticket: the slot goes back to the default branch, the branch is kept |
| `git-slot done <slot>` | Lands the branch (one commit: fast-forward; several: `--no-ff`, message `#<n>: Merge branch '<branch>'`; what lands carries `Closes #<n>`, so the ticket closes) into the default branch from the slot itself (whatever the main checkout is on; a conflict or a branch behind leaves the slot on its branch, to rebase), pushes, deletes it, frees the slot; the main checkout is fast-forwarded only when it is on the default branch |
| `git-slot remove <slot> [--force]` | Removes the worktree |
| `git-slot renumber` | Once per repo after upgrading to v7 (the main checkout became slot 0): moves `<repo>-2` to `<repo>-1` and so on, each keeping its ports; links follow, then each moved slot is set up again (node_modules reinstalled, its database `_<n>` of the new number created; the old one is left as is). Every other command refuses until it ran |
| `git-slot register [<dir>...]` / `git-slot projects` | Adds a repo to the user's map of projects (`~/.git-slot/projects.json`, every command does it by itself) / lists them |

Slot commands run from the main checkout; `list`, `env` and `link` from any checkout.

## Configuration

In each repo's `package.json` (`myStack`, its name before v2, is still read):

```json
"localDev": {
  "services": {
    "api": { "port": 3001, "run": "pnpm start:dev" },
    "db": { "port": 5432, "http": false }
  },
  "env": {
    "PORT": "{port:api}",
    "WEB_URL": "{url:web/web}",
    "DATABASE_URL": "{database:DATABASE_URL}"
  },
  "slot": { "copy": ["Library"], "setup": ["pnpm install"] }
}
```

- `services`: the ports of the main checkout. Slot n adds `10 * n`. `"http": false`: not an HTTP server (a
  database), so no local host name (see Library).
- `env`: the keys written to `.env.local`. `{port:<service>}` and `{url:<service>}` point at this checkout,
  `{port:<repo>/<service>}` at a sibling repo (`<parent>/<repo>`): its main checkout, or the slot `git-slot link` chose.
  `{dir:<repo>}` is that checkout's folder, for a script reading its files (`"SERVER_DIR": "{dir:server}"`, then
  `${SERVER_DIR}/openapi/web.json`, falling back to `../server` without git-slot).
  `{database:<KEY>}` takes the main checkout's `.env` URL with the database name suffixed `_<n>` (slots only);
  `{database:<KEY>@<service>}` (`DATABASE_URL@workspace/db`) also puts that service's port in it, main checkout
  included, so the URL follows a database a port supervisor moved.
- `slot.copy` (`wt` before v5, still read): files or folders git doesn't carry, copied from the main checkout into a new slot (along with the files
  an `env.map.json` lists). `slot.setup`: commands run in a new slot (default `pnpm install` at the root and in every
  folder holding a tracked `pnpm-lock.yaml`, a nested pnpm project outside the root's workspace).

A pnpm `link:` dependency into a sibling repo (`"@acme/server-lib": "link:../server/lib"`, written for the main
checkouts) would resolve in a slot to `<parent>.wt/server/lib`, which does not exist: `setup`, `env`, `link`, `free`
and `done` point `node_modules/<name>` (a junction on Windows) at the same checkout as `{dir:server}`, the linked slot or
the main checkout. `pnpm install` puts its own link back: run `git-slot env` after it.

`.env.local` gets a managed block; a line written below it overrides a key:

```
# local services: start (generated: override a key on a line below the block)
PORT=3011
WEB_URL=http://localhost:4110
# local services: end
```

Your app loads `.env.local` before `.env` (Vite does it already).

## Library

Other tools read and write the same layout through the library:

```ts
import { resolveCheckout, resolveEnv, writeBlock, listSlots } from '@lxtzfr/git-slot'

const checkout = resolveCheckout(process.cwd()) // { path, main, repo, n, name, links }
const { values, skipped } = resolveEnv(checkout, { portOf: (target) => leasedPort(target) })
writeBlock(checkout.path, values)
```

Each HTTP service also has a stable host name without a port, `[<service>.]<repo>[-<n>].<org>.localhost`
(`web.veezbot.localhost`, `web-1.veezbot.localhost`, `robot.workspace.veezbot.localhost`): `<org>` is the `origin`
remote's owner, the `<service>.` label is left out for a checkout's only service with a port or one named after the
repo. git-slot only names them; a tool serving them (a reverse proxy routing by Host) renders `{url:...}` with them:

```ts
import { refTarget, resolveEnv, serviceHost } from '@lxtzfr/git-slot'

serviceHost(refTarget(checkout, 'web')) // 'web-1.veezbot.localhost', undefined for "http": false
resolveEnv(checkout, { portOf, hostOf: serviceHost }) // {url:...} -> http://<host>; {port:...} unchanged
```

Without `hostOf` (`git-slot env`), URLs stay `http://localhost:<port>`: a project never needs the proxy.

[porlocal](https://github.com/lxtzfr/porlocal) uses it to give services free ports and keep every `.env.local`
pointing at them.

Stable contracts (a change is a major version): the slot layout, the host name scheme, the `.env.local` block markers, the `localDev` keys,
the slot file `git-slot.json` (`my-stack-wt.json` before v5, still read) in each worktree's git dir (`version` field), and the library exports.

## License

MIT
