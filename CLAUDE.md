# git-slot

Worktree slots for multi-repo dev (`@lxtzfr/git-slot`, formerly `@lxtzfr/wt`): one long-lived worktree per ticket (`<parent>.wt/<repo>-<n>`), its
own ports (declared + 10 per slot), links between sibling repos' slots, all written to each checkout's `.env.local`
block. A CLI (`git-slot`, `wt` before v5) and the typed library other tools build on (porlocal, my-stack's core kit).

## Commands

- `pnpm install` (builds `dist/` through `prepare`), `pnpm build`, `pnpm test` (builds, then vitest: real git repos
  with a bare origin in a temp dir, the built CLI spawned), `pnpm typecheck`.
- `node dist/cli.js --help`. Try it on a repo without touching it: `git-slot list` is read-only.

## Layout

- `skills/git-slot/SKILL.md`: the Claude Code skill shipped in the package (consumers link it): a change to a command,
  an option or the `localDev` config updates it in the same commit.
- `src/cli.ts`: the commands (`register`, `projects`, `new`, `list`, `setup`, `env`, `link`, `done`, `free`, `remove`, `renumber`); `src/index.ts`: the
  library's public surface, nothing else is API.
- `paths.ts` (slot layout), `slots.ts` (git worktrees), `checkout.ts` (the checkout a cwd is in), `marker.ts` (the
  slot's `git-slot.json` in its git dir, `my-stack-wt.json` before v5), `config.ts` (package.json `localDev`, formerly `myStack`), `services.ts` (ports, links,
  `resolveEnv`), `hosts.ts` (services' local host names), `envLocal.ts` (the `.env.local` block), `setup.ts`, `linkDeps.ts` (pnpm `link:` deps into a sibling repo, pointed at the linked checkout), `registry.ts` (the user's map of projects, written by every command).

## Rules

- Contracts read by other tools: the `.env.local` block markers, `git-slot.json` (`MARKER_VERSION`), the
  `localDev` package.json keys, the slot layout (`<parent>.wt/`, kept by the v5 rename: changing it moves every slot; the main checkout is `MAIN`, 0 since v7, never a literal), the host name scheme (`serviceHost`), the user's project map `~/.git-slot/projects.json` (`GIT_SLOT_HOME`), the library exports. Changing one is a breaking change: major bump.
- Reading and resolving (`resolveCheckout`, `resolveEnv`, `readBlock`, ...) never prints: a daemon calls them. What
  acts logs `[git-slot] ...` lines (`applyEnv` takes a `log`); the CLI turns a `SlotError` into its message and exit 1.
- No tracker: git-slot places branches, never creates or reads an issue (GitHub, GitLab, none: the caller's job).
- Paths go through `normalize()` (realpath, `/`): git prints `C:/...`, a cwd may be a Windows 8.3 short one.
- Commits start with `#<n>: `, one branch per issue (`<n>-<slug>`), landed with `git-slot done`'s rule (one commit: fast-forward, several: `--no-ff`; `Closes #<n>` in what lands). No Claude attribution
  anywhere (no trailer, no session link). LF only.
- Release: bump `version`, tag `v<version>`, push the tag (consumers install `github:lxtzfr/git-slot#v<version>`).
