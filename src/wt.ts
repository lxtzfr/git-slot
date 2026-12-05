#!/usr/bin/env node
// `wt` before v5: the same CLI with a hint, until no project runs `pnpm wt` any more.

console.error('[git-slot] `wt` is now `git-slot` (`pnpm git-slot`): this alias goes in a later major.')
await import('./cli.js')
