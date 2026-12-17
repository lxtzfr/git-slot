// The library other tools (porlocal, an IDE view) build on: the slot layout, the links, the services and the
// `.env.local` block, exactly as the `git-slot` CLI reads and writes them.

export { resolveCheckout, currentCheckout, type Checkout } from './checkout.js'
export { CONFIG_KEY, projectConfig, slotConfig, type ProjectConfig, type ServiceDecl, type SlotSetup } from './config.js'
export { LOCAL_ENV, BLOCK_START, BLOCK_END, readEnv, readBlock, writeBlock } from './envLocal.js'
export { MARKER_FILE, LEGACY_MARKER_FILE, MARKER_VERSION, markerPath, markerVersion, readMarker, writeMarker, type Links, type Marker } from './marker.js'
export { MAIN, isSlotNumber, normalize, slotsDir, slotPath, checkoutPath, repoMain, slotNumber } from './paths.js'
export { SlotError } from './run.js'
export { slotPort, refTarget, declaredPort, slotPortOf, envRefs, resolveEnv, applyEnv, type Target, type PortOf, type ResolvedEnv } from './services.js'
export { serviceHost, type HostOf } from './hosts.js'
export { packageDirs, siblingDeps, linkSiblingDeps, type SiblingDep } from './linkDeps.js'
export { mainRoot, isMainCheckout, defaultBranch, listSlots, listWorktrees, unnumberedSlots, findSlot, isClean, unityOpen, isFree, type Slot, type Worktree } from './slots.js'
export { registerProject, listProjects, registryFile, type RegisteredProject } from './registry.js'
