import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BLOCK_END, BLOCK_START, envRefs, listProjects, listWorktrees, registerProject, projectConfig, slotConfig, markerPath, LEGACY_MARKER_FILE, writeMarker, normalize, readBlock, readMarker, refTarget, resolveCheckout, resolveEnv, serviceHost, slotPath, writeBlock, type Checkout } from '../src/index.js'
import { sh, workspace } from './helpers.js'

const ws = workspace({
  server: { services: { api: { port: 3001 } }, env: { PORT: '{port:api}', DATABASE_URL: '{database:DATABASE_URL}' } },
  web: { services: { web: { port: 4100 } }, env: { API_URL: '{url:server/api}' } },
})
const server = ws.main('server')
const web = ws.main('web')

describe('resolveCheckout', () => {
  it('tells a main checkout, a slot and a worktree outside the layout apart', () => {
    sh(server, 'git', 'worktree', 'add', '--quiet', '--detach', slotPath(server, 3))
    sh(server, 'git', 'worktree', 'add', '--quiet', '--detach', join(ws.root, 'elsewhere'))
    expect(resolveCheckout(join(server, 'node_modules', '..'))).toMatchObject({ n: 0, name: 'server', main: server })
    expect(resolveCheckout(slotPath(server, 3))).toMatchObject({ n: 3, name: 'server-3', main: server })
    expect(resolveCheckout(join(ws.root, 'elsewhere'))).toMatchObject({ n: null, name: 'server@elsewhere' })
    const plain = normalize(mkdtempSync(join(tmpdir(), 'wt-plain-')))
    expect(resolveCheckout(plain)).toMatchObject({ path: plain, main: plain, n: 0, links: {} })
  })

  it('reads an older marker as the current one, dropping its ticket fields, its links renumbered', () => {
    writeFileSync(markerPath(slotPath(server, 3)), JSON.stringify({ version: 1, branch: 'b', issue: 4, title: 'T', links: { web: 2 } }))
    expect(readMarker(slotPath(server, 3))).toEqual({ version: 3, branch: 'b', lastSession: null, links: { web: 1 } })
  })

  it('reads the pre-v5 marker file, replaced by the next write', () => {
    const slot = slotPath(server, 3)
    const legacy = join(markerPath(slot), '..', LEGACY_MARKER_FILE)
    writeFileSync(legacy, JSON.stringify({ version: 2, branch: 'old', links: {} }))
    rmSync(markerPath(slot), { force: true })
    expect(readMarker(slot).branch).toBe('old')
    writeMarker(slot, { branch: 'new' })
    expect(existsSync(legacy)).toBe(false)
    expect(readMarker(slot).branch).toBe('new')
  })
})

describe('resolveEnv', () => {
  const slot: Checkout = { path: slotPath(web, 2), main: web, repo: 'web', n: 2, name: 'web-2', links: { server: 3 } }

  it('follows the links, or takes the ports another tool leased', () => {
    sh(web, 'git', 'worktree', 'add', '--quiet', '--detach', slot.path)
    expect(resolveEnv(slot).values).toEqual({ API_URL: 'http://localhost:3031' })
    expect(resolveEnv(slot, { portOf: (t) => (t.repo === 'server' ? 5000 : undefined) }).values).toEqual({ API_URL: 'http://localhost:5000' })
    expect(resolveEnv(slot, { portOf: () => undefined }).skipped).toEqual([{ key: 'API_URL', reason: 'no port for server/api' }])
    expect(envRefs(slot)).toEqual([{ key: 'API_URL', target: { path: slotPath(server, 3), main: server, repo: 'server', n: 3, service: 'api' } }])
  })

  it("gives a sibling checkout's folder: its main, or the linked slot", () => {
    const env = { SERVER_DIR: '{dir:server}' }
    expect(resolveEnv(resolveCheckout(web), { env }).values).toEqual({ SERVER_DIR: server })
    expect(resolveEnv(slot, { env }).values).toEqual({ SERVER_DIR: slotPath(server, 3) })
    expect(resolveEnv({ ...slot, links: { server: 7 } }, { env }).skipped).toEqual([{ key: 'SERVER_DIR', reason: `${slotPath(server, 7)} does not exist` }])
    expect(envRefs(slot, env)).toEqual([])
  })

  it('gives a slot its own database, the main checkout keeps its .env', () => {
    writeFileSync(join(server, '.env'), 'DATABASE_URL="postgres://u:p@localhost:5432/app"\n')
    const main = resolveCheckout(server)
    expect(resolveEnv(main).values).toEqual({ PORT: '3001' })
    const r = resolveEnv({ ...main, path: slotPath(server, 3), n: 3 })
    expect(r.values).toEqual({ PORT: '3031', DATABASE_URL: 'postgres://u:p@localhost:5432/app_3' })
    expect(r.secret).toEqual(['DATABASE_URL'])
  })

  it('a database URL with @<service> takes that service\'s port, in the main checkout too', () => {
    writeFileSync(join(server, '.env'), 'DATABASE_URL="postgres://u:p@localhost:5432/app"\n')
    const env = { DATABASE_URL: '{database:DATABASE_URL@db}' }
    const main = resolveCheckout(server)
    const db = (target: { service: string }) => (target.service === 'db' ? 4101 : undefined)
    expect(resolveEnv(main, { env, portOf: db }).values).toEqual({ DATABASE_URL: 'postgres://u:p@localhost:4101/app' })
    expect(resolveEnv({ ...main, path: slotPath(server, 3), n: 3 }, { env, portOf: db }).values).toEqual({ DATABASE_URL: 'postgres://u:p@localhost:4101/app_3' })
    expect(envRefs(main, env)).toEqual([{ key: 'DATABASE_URL', target: expect.objectContaining({ service: 'db' }) }])
    expect(resolveEnv(main, { env, portOf: () => undefined }).skipped).toEqual([{ key: 'DATABASE_URL', reason: 'no port for db' }])
  })
})

describe('serviceHost', () => {
  const vz = workspace({
    web: { services: { web: { port: 4311 } }, env: { PORT: '{port:web}', API_URL: '{url:server/api}', DB_URL: '{url:workspace/db}' } },
    server: { services: { api: { port: 4310 } } },
    workspace: { services: { db: { port: 5432, http: false }, stream: { port: 9997 }, robot: { port: 4320 } } },
  })
  const tra = workspace({ server: { services: { api: { port: 3001 } } } })
  for (const repo of ['web', 'server', 'workspace']) sh(vz.main(repo), 'git', 'remote', 'set-url', 'origin', `git@github.com:veezbot/${repo}.git`)
  sh(tra.main('server'), 'git', 'remote', 'set-url', 'origin', 'https://github.com/TRA-SIM/server.git')
  const host = (dir: string, service: string, n: number | null = 0, path = dir) => serviceHost(refTarget({ ...resolveCheckout(dir), n, path }, service))

  it("names a checkout's HTTP services under its org", () => {
    expect(host(vz.main('web'), 'web')).toBe('web.veezbot.localhost')
    expect(host(vz.main('web'), 'web', 2, slotPath(vz.main('web'), 2))).toBe('web-2.veezbot.localhost')
    expect(host(vz.main('server'), 'api')).toBe('server.veezbot.localhost')
    expect(host(vz.main('workspace'), 'robot')).toBe('robot.workspace.veezbot.localhost')
    expect(host(vz.main('workspace'), 'db')).toBeUndefined()
    expect(host(tra.main('server'), 'api', 2, slotPath(tra.main('server'), 2))).toBe('server-2.tra-sim.localhost')
    expect(() => host(vz.main('web'), 'nope')).toThrow('declares no service "nope"')
  })

  it('names a worktree outside the slots after its folder, an org without a remote after the parent folder', () => {
    const other = join(vz.root, 'code_protection')
    sh(vz.main('web'), 'git', 'worktree', 'add', '--quiet', '--detach', other)
    expect(serviceHost(refTarget(resolveCheckout(other), 'web'))).toBe('web-code-protection.veezbot.localhost')
    sh(vz.main('server'), 'git', 'remote', 'remove', 'origin')
    expect(host(vz.main('server'), 'api')).toBe('server.ws.localhost')
  })

  it('renders {url:...} with the host names only when asked', () => {
    const web = resolveCheckout(vz.main('web'))
    expect(resolveEnv(web).values).toEqual({ PORT: '4311', API_URL: 'http://localhost:4310', DB_URL: 'http://localhost:5432' })
    expect(resolveEnv(web, { hostOf: serviceHost }).values).toEqual({ PORT: '4311', API_URL: 'http://server.ws.localhost', DB_URL: 'http://localhost:5432' })
  })
})

describe('.env.local block', () => {
  it('replaces the block only, and says when the file changed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wt-env-'))
    writeFileSync(join(dir, '.env.local'), 'OTHER=1\n')
    expect(writeBlock(dir, { A: '1' })).toBe(true)
    expect(writeBlock(dir, { A: '1' })).toBe(false)
    expect(readBlock(dir)).toEqual({ A: '1' })
    expect(writeBlock(dir, {})).toBe(true)
    expect(readBlock(dir)).toEqual({})
  })

  it('reads a v1 block, and replaces it with the new markers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wt-env-'))
    writeFileSync(join(dir, '.env.local'), '# my-stack services: start (rewritten by `pnpm wt env`)\nA=1\n# my-stack services: end\nOTHER=1\n')
    expect(readBlock(dir)).toEqual({ A: '1' })
    expect(writeBlock(dir, { A: '2' })).toBe(true)
    expect(readFileSync(join(dir, '.env.local'), 'utf-8')).toBe(`${BLOCK_START}\nA=2\n${BLOCK_END}\nOTHER=1\n`)
  })
})

describe('projectConfig', () => {
  it('reads localDev, else the v1 myStack key', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wt-config-'))
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ myStack: { env: { A: '1' } } }))
    expect(projectConfig(dir).env).toEqual({ A: '1' })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ myStack: { env: { A: '1' } }, localDev: { env: { B: '2' } } }))
    expect(projectConfig(dir).env).toEqual({ B: '2' })
  })

  it('reads the slot setup from `slot`, else the pre-v5 `wt` key', () => {
    expect(slotConfig({ wt: { setup: ['a'] } })).toEqual({ setup: ['a'] })
    expect(slotConfig({ wt: { setup: ['a'] }, slot: { setup: ['b'] } })).toEqual({ setup: ['b'] })
  })
})



describe('worktrees and the project map', () => {
  it('lists every worktree, those outside the slot layout too, not one deleted by hand', () => {
    sh(server, 'git', 'worktree', 'add', '--quiet', '--detach', slotPath(server, 8))
    rmSync(slotPath(server, 8), { recursive: true, force: true })
    const list = listWorktrees(server)
    expect(list.map((w) => w.name)).not.toContain('server-8')
    expect(list.map((w) => [w.name, w.n])).toEqual(expect.arrayContaining([['server', 0], ['server-3', 3], ['elsewhere', null]]))
  })

  it('registers a main checkout once, lists the ones still there', () => {
    registerProject(server)
    registerProject(server)
    const gone = normalize(mkdtempSync(join(tmpdir(), 'wt-gone-')))
    registerProject(gone)
    expect(listProjects().map((p) => p.path)).toContain(server)
    expect(listProjects().map((p) => p.path)).not.toContain(gone)
  })

  it('still lists the projects of the pre-v5 map', () => {
    mkdirSync(process.env.WT_HOME!, { recursive: true })
    writeFileSync(join(process.env.WT_HOME!, 'projects.json'), JSON.stringify({ [web]: new Date().toISOString() }))
    expect(listProjects().map((p) => p.path)).toEqual(expect.arrayContaining([server, web]))
  })
})
