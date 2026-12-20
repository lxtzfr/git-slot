---
name: git-slot
description: Using git-slot (`pnpm git-slot`) - long-lived git worktree slots per ticket with their own ports, `.env.local` and links between sibling repos; `new --slot`, `list`, `env`, `link`, `setup`, `free`, `done`, `--repos` over several repos; the `localDev` config (`services`, `env` templates, `slot.copy` / `slot.setup`). Use in a repo that has a `git-slot` script when opening, listing, linking, freeing or landing a slot, or changing ports, `localDev` or `.env.local`.
---

# git-slot

A repo with a `git-slot` script in `package.json` runs it as `pnpm git-slot <command>`. Full reference: `pnpm git-slot
--help` and `node_modules/@lxtzfr/git-slot/README.md` (this skill's version is the installed one).

## Layout

- The main checkout is slot 0 (`<parent>/<repo>`); slot n >= 1 is the worktree `<parent>.wt/<repo>-<n>`. A slot's path
  never changes: its IDE window, caches and Unity `Library` stay valid, the branch carries the ticket. Never rename or
  move a slot, never put a worktree inside the repo.
- Branches are named after their ticket, `<n>-<slug>` (`22-login`): git-slot creates no issue, it reads the number
  for the merge message and the session name.
- A branch is checked out in one place at a time: to work on a slot's branch elsewhere, free the slot first.

## Commands

- Slot commands (`new`, `setup`, `free`, `done`, `remove`, `renumber`) run from the main checkout; `list`, `env`, `link` from any
  checkout.
- `new <branch>` takes the main checkout when it is free (default branch, clean, Unity closed); `--slot` takes a free
  slot instead and sets it up, `--new-slot` creates one when none is free (disk, a database, an IDE entry: only when
  the user agreed). `new --new-slot` with no branch creates a free slot, set up, for a ticket picked later (a Unity
  `Library` copy done ahead; same go needed). A new branch starts from the local default branch when it is ahead of origin's (commits landed,
  not pushed yet), else from origin's. It prints the session name and, for a slot, the folder to open.
- `new --repos server=22-login,web=13-login` (from a workspace repo, the repos beside it or inside it): one checkout per repo, linked
  both ways; every repo is checked before any moves. From a single repo: `new <branch> --slot --link server-1`.
- `list`: slots, branch, clean or dirty, links, last session.
- `free <slot>`: back to the default branch, the branch kept (`new <branch> --slot` takes it back).
- `done <slot>`: lands the branch into the default branch from the slot itself (one commit: fast-forward; several:
  `--no-ff`), with `Closes #<n>` in what lands (the merge commit, or added to the single commit) for a `<n>-<slug>`
  branch, pushes (with the local default branch's unpushed commits the branch started from), deletes the branch, frees the slot. A conflict or a branch behind leaves the slot on its branch:
  rebase it on `origin/<default>` there, never merge the default branch into it, then `done` again.
- `env`: rewrites this checkout's `.env.local` block (after a port, `localDev.env` or link change), then restart its
  services. It also points the pnpm `link:` deps into a sibling repo (`link:../server/lib`) at the linked checkout
  (`setup`, `link`, `free`, `done` too): run it after a `pnpm install` in a slot, which puts pnpm's missing
  `<parent>.wt/server/lib` back. `link [<repo>-<n> | <repo>]`: shows or changes which checkout of a sibling repo this one talks to.
- `renumber` (from the main checkout, once per repo after the move to v7: slots numbered from 2 before): moves
  `<repo>-<n>` to `<repo>-<n-1>`, ports kept, links shifted, each set up again (node_modules, its `_<n>` database);
  every other command refuses until it ran. Close Unity and the slots' dev servers first; then reopen each moved
  folder in its IDE / Unity Hub.
- `setup <slot>`: copies the missing env files again, rewrites `.env.local`, runs the setup commands.
- Unity: close the slot's Editor before `new` / `free` / `done` switch its branch (`free` and `done` refuse while it
  is open).

## Configuration (`package.json` `localDev`)

- `services`: each dev server with the main checkout's port (`"api": { "port": 3001, "run": "pnpm dev" }`); slot n adds
  `10 * n`. `"http": false` for a database (no local host name).
- `env`: the keys written to `.env.local`: `{port:<service>}` / `{url:<service>}` (this checkout),
  `{port:<repo>/<service>}` (a sibling repo: its main checkout or the linked slot), `{dir:<repo>}` (that checkout's
  folder), `{database:<KEY>}` (the `.env` URL with `_<n>` appended to the database name in a slot; `{database:<KEY>@<ref>}`
  also takes that service's port, in the main checkout too: the URL follows a moved database).
- `slot.copy`: files git doesn't carry, copied from the main checkout into a new slot (`Library`, besides the files
  `env.map.json` lists); `slot.setup`: commands run in a new slot (default `pnpm install` at the root and in each folder
  with a tracked `pnpm-lock.yaml`).
- `.env.local` holds a generated block; a line below it overrides a key. The app loads `.env.local` before `.env` and
  reads every port and sibling URL from the environment, falling back to the main checkout's value, so a clone runs
  without git-slot.
