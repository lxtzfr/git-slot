import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { markerPath, normalize, readBlock, readMarker, resolveCheckout, siblingDeps, slotPath } from '../src/index.js'
import { installDirs } from '../src/setup.js'
import { gitSlot, sh, workspace } from './helpers.js'

// A ticket over 2 repos: web reads the server's URL, the server the web's.
const ws = workspace({
  server: { services: { api: { port: 3001 } }, env: { PORT: '{port:api}', WEB_URL: '{url:web/web}' } },
  web: { services: { web: { port: 4100 } }, env: { PORT: '{port:web}', API_URL: '{url:server/api}' } },
})
const server = ws.main('server')
const web = ws.main('web')
const server1 = slotPath(server, 1)
const web1 = slotPath(web, 1)

describe('git-slot', () => {
  beforeAll(() => {
    expect(gitSlot(server, 'env').status).toBe(0)
    expect(gitSlot(web, 'env').status).toBe(0)
  })

  it('writes the main checkouts declared ports', () => {
    expect(readBlock(server)).toEqual({ PORT: '3001', WEB_URL: 'http://localhost:4100' })
    expect(readBlock(web)).toEqual({ PORT: '4100', API_URL: 'http://localhost:3001' })
  })

  it('puts a ticket in the main checkout when it is free', () => {
    const r = gitSlot(server, 'new', '4-main')
    expect(r.status, r.out).toBe(0)
    expect(sh(server, 'git', 'branch', '--show-current')).toBe('4-main')
    expect(readMarker(server)).toMatchObject({ branch: '4-main' })
    expect(existsSync(server1)).toBe(false)
  })

  it('asks before a slot when the main checkout is busy', () => {
    const r = gitSlot(server, 'new', '5-x')
    expect(r.status).toBe(1)
    expect(r.out).toContain('main checkout')
    expect(r.out).toContain('busy (on 4-main)')
    expect(r.out).toContain('--slot')
  })

  it('refuses a name git would refuse as a branch', () => {
    expect(gitSlot(server, 'new', 'bad..name', '--slot').out).toContain('not a valid branch name')
  })

  it('creates a slot only when asked', () => {
    const r = gitSlot(server, 'new', '5-x', '--slot')
    expect(r.status).toBe(1)
    expect(r.out).toContain('no free slot')
    sh(server, 'git', 'switch', '--quiet', 'main')
  })

  it('opens a ticket over two repos, linked both ways', () => {
    expect(gitSlot(server, 'new', '5-x', '--new-slot').status).toBe(0)
    expect(readBlock(server1)).toEqual({ PORT: '3011', WEB_URL: 'http://localhost:4100' })

    const r = gitSlot(web, 'new', '5-x', '--new-slot', '--link', 'server-1')
    expect(r.status, r.out).toBe(0)
    expect(readBlock(web1)).toEqual({ PORT: '4110', API_URL: 'http://localhost:3011' })
    expect(readMarker(web1)).toMatchObject({ version: 3, branch: '5-x', links: { server: 1 } })
    expect(readMarker(server1).links).toEqual({ web: 1 })
    expect(readBlock(server1).WEB_URL).toBe('http://localhost:4110')
  })

  it('lists the slots with their branch and links', () => {
    const out = gitSlot(server, 'list').out
    expect(out).toMatch(/server-1\s+5-x\s+clean\s+web-1/)
  })

  it('refuses slot commands outside the main checkout', () => {
    expect(gitSlot(server1, 'free', 'server-1').out).toContain('run it from the main checkout')
  })

  it('frees a slot: its links and their links back are gone', () => {
    const r = gitSlot(server, 'free', 'server-1')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('`git-slot new 5-x --slot` takes it back')
    expect(readMarker(server1)).toMatchObject({ branch: null, links: {} })
    expect(readMarker(web1).links).toEqual({})
    expect(readBlock(web1).API_URL).toBe('http://localhost:3001')
    expect(sh(server1, 'git', 'branch', '--list', '5-x')).toContain('5-x')
  })

  it('reuses a free slot for the next ticket, started from the local default branch when it is ahead', () => {
    sh(server, 'git', 'commit', '--quiet', '--allow-empty', '-m', 'landed, not pushed')
    const r = gitSlot(server, 'new', '6-y', '--slot')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('reusing server-1')
    expect(r.out).toContain('starting from the local main: 1 commit(s) not pushed yet')
    expect(sh(server1, 'git', 'log', '-1', '--format=%s', '6-y')).toBe('landed, not pushed')
  })

  it('merges a done ticket with a merge commit and frees its slot', () => {
    writeFileSync(join(web1, 'feature.txt'), 'x\n')
    sh(web1, 'git', 'add', 'feature.txt')
    sh(web1, 'git', 'commit', '--quiet', '-m', '#5: feature')
    writeFileSync(join(web1, 'feature.txt'), 'y\n')
    sh(web1, 'git', 'commit', '--quiet', '-am', '#5: feature, second step')
    const r = gitSlot(web, 'done', 'web-1')
    expect(r.status, r.out).toBe(0)
    expect(existsSync(join(web, 'feature.txt'))).toBe(true)
    expect(sh(web, 'git', 'log', '-1', '--format=%s %P')).toMatch(/^#5: Merge branch '5-x' \w+ \w+$/)
    expect(sh(web, 'git', 'log', '-1', '--format=%b')).toBe('Closes #5')
    expect(sh(web, 'git', 'ls-remote', '--heads', 'origin', '5-x')).toBe('')
    expect(readMarker(web1).branch).toBeNull()
  })

  it('fast-forwards a one-commit ticket from the slot while the main checkout is busy on another branch, leaving it alone', () => {
    writeFileSync(join(server1, 'api.txt'), 'x\n')
    sh(server1, 'git', 'add', 'api.txt')
    sh(server1, 'git', 'commit', '--quiet', '-m', '#6: api')
    sh(server, 'git', 'switch', '--quiet', '-c', 'other')
    writeFileSync(join(server, 'wip.txt'), 'wip\n')

    const r = gitSlot(server, 'done', 'server-1')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('main checkout on other: not updated')
    expect(r.out).toContain('--ff-only')
    expect(sh(server, 'git', 'branch', '--show-current')).toBe('other')
    expect(readFileSync(join(server, 'wip.txt'), 'utf-8')).toBe('wip\n')
    sh(server, 'git', 'fetch', '--quiet', 'origin')
    expect(sh(server, 'git', 'log', '-1', '--format=%s %P', 'origin/main')).toMatch(/^#6: api \w+$/)
    expect(sh(server, 'git', 'log', '-1', '--format=%b', 'origin/main')).toBe('Closes #6')
    expect(sh(server, 'git', 'branch', '--list', '6-y')).toBe('')
    expect(readMarker(server1).branch).toBeNull()
  })

  it('gives a conflicting ticket back to its slot, nothing pushed', () => {
    expect(gitSlot(server, 'new', '7-z', '--slot').status).toBe(0)
    writeFileSync(join(server1, 'api.txt'), 'slot\n')
    sh(server1, 'git', 'commit', '--quiet', '-am', '#7: slot side')
    const other = join(ws.root, 'server-elsewhere')
    sh(server, 'git', 'worktree', 'add', '--quiet', '--detach', other, 'origin/main')
    writeFileSync(join(other, 'api.txt'), 'main\n')
    sh(other, 'git', 'commit', '--quiet', '-am', 'main side')
    sh(other, 'git', 'push', '--quiet', 'origin', 'HEAD:main')
    const pushed = sh(other, 'git', 'rev-parse', 'HEAD')

    const r = gitSlot(server, 'done', 'server-1')
    expect(r.status).toBe(1)
    expect(r.out).toContain('7-z not merged')
    expect(sh(server1, 'git', 'branch', '--show-current')).toBe('7-z')
    expect(sh(server1, 'git', 'status', '--porcelain')).toBe('')
    expect(sh(server, 'git', 'ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0]).toBe(pushed)
  })

  it('keeps a hand-written override below the block', () => {
    writeFileSync(join(web, '.env.local'), `${readFileSync(join(web, '.env.local'), 'utf-8')}API_URL=http://localhost:9999\n`)
    expect(gitSlot(web, 'env').status).toBe(0)
    expect(readFileSync(join(web, '.env.local'), 'utf-8').trim().split('\n').at(-1)).toBe('API_URL=http://localhost:9999')
  })

  it('removes a slot', () => {
    expect(gitSlot(web, 'remove', 'web-1').status).toBe(0)
    expect(existsSync(web1)).toBe(false)
  })

  it('creates a free slot with no branch, for a ticket picked later', () => {
    expect(gitSlot(web, 'new').out).toContain('usage: git-slot new <branch>')
    expect(gitSlot(web, 'new', '--slot').out).toContain('usage: git-slot new <branch>')
    const r = gitSlot(web, 'new', '--new-slot')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('web-1 is free')
    expect(sh(web1, 'git', 'branch', '--show-current')).toBe('')
    expect(sh(web1, 'git', 'rev-parse', 'HEAD')).toBe(sh(web, 'git', 'rev-parse', 'origin/main'))
    expect(readMarker(web1)).toMatchObject({ version: 3, branch: null, links: {} })
    expect(readBlock(web1)).toEqual({ PORT: '4110', API_URL: 'http://localhost:3001' })
    expect(gitSlot(web, 'list').out).toMatch(/web-1\s+\(free\)\s+clean/)
    expect(gitSlot(web1, 'new', '--new-slot').out).toContain('run it from the main checkout')

    const next = gitSlot(web, 'new', '8-w', '--slot')
    expect(next.status, next.out).toBe(0)
    expect(next.out).toContain('reusing web-1')
  })

  it('registers its repo by itself, and by hand', () => {
    expect(gitSlot(web, 'projects').out).toContain(web)
    const other = workspace({ api: {} }).main('api')
    expect(gitSlot(other, 'register').status).toBe(0)
    expect(gitSlot(other, 'projects').out).toContain(other)
  })

  it('places a branch per repo from the workspace repo, nothing moved when one is busy', () => {
    const other = workspace({ a: {}, b: {} })
    sh(other.root, 'git', 'init', '--quiet', '--initial-branch=main')
    sh(other.root, 'git', 'commit', '--quiet', '--allow-empty', '-m', 'init')
    writeFileSync(join(other.main('b'), 'wip.txt'), 'wip\n')
    const busy = gitSlot(other.root, 'new', '--repos', 'a=1-x,b=2-x')
    expect(busy.status).toBe(1)
    expect(busy.out).toContain('busy (uncommitted changes)')
    expect(sh(other.main('a'), 'git', 'branch', '--show-current')).toBe('main')

    sh(other.main('b'), 'git', 'clean', '--quiet', '-f')
    const r = gitSlot(other.root, 'new', '--repos', 'a=1-x,b=2-x')
    expect(r.status, r.out).toBe(0)
    expect(sh(other.main('a'), 'git', 'branch', '--show-current')).toBe('1-x')
    expect(sh(other.main('b'), 'git', 'branch', '--show-current')).toBe('2-x')
    // Two repos placed twice: dozens of git processes, past vitest's 5 s on Windows
  }, 20_000)

  it('finds the repos beside the workspace repo too', () => {
    const other = workspace({ workspace: {}, a: {}, b: {} })
    const r = gitSlot(other.main('workspace'), 'new', '--repos', 'a=1-x,b=2-x')
    expect(r.status, r.out).toBe(0)
    expect(sh(other.main('b'), 'git', 'branch', '--show-current')).toBe('2-x')
  }, 20_000)

  it('takes a repo given as a path from the workspace repo, named after its folder', () => {
    const other = workspace({ workspace: {}, a: {}, b: {} })
    const r = gitSlot(other.main('workspace'), 'new', '--repos', '../a=1-x,../b=2-x')
    expect(r.status, r.out).toBe(0)
    expect(sh(other.main('b'), 'git', 'branch', '--show-current')).toBe('2-x')
    expect(readMarker(other.main('b'))).toMatchObject({ branch: '2-x' })
  }, 20_000)

  it("points pnpm link: deps into a sibling repo at the linked checkout, and installs each pnpm project", () => {
    const deps = workspace({ robot: {}, server: {} })
    const robot = deps.main('robot')
    const server = deps.main('server')
    const commit = (main: string, files: Record<string, string>) => {
      for (const [file, content] of Object.entries(files)) {
        mkdirSync(dirname(join(main, file)), { recursive: true })
        writeFileSync(join(main, file), content)
      }
      sh(main, 'git', 'add', '.')
      sh(main, 'git', 'commit', '--quiet', '-m', 'files')
      sh(main, 'git', 'push', '--quiet')
    }
    commit(robot, { 'lib/package.json': '{ "name": "robot-lib" }\n' })
    const pkg = JSON.parse(readFileSync(join(server, 'package.json'), 'utf-8'))
    commit(server, {
      'package.json': JSON.stringify({ ...pkg, dependencies: { 'robot-lib': 'link:../robot/lib', 'server-lib': 'link:./lib' } }),
      'lib/package.json': JSON.stringify({ name: 'server-lib', devDependencies: { '@x/robot-lib': 'link:../../robot/lib' } }),
      'lib/pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    })
    expect(installDirs(server)).toEqual(['', 'lib'])

    expect(gitSlot(robot, 'new', '1-x', '--new-slot').status).toBe(0)
    const r = gitSlot(server, 'new', '1-x', '--new-slot', '--link', 'robot-1')
    expect(r.status, r.out).toBe(0)
    const server1 = slotPath(server, 1)
    const robotLib1 = slotPath(robot, 1) + '/lib'
    expect(siblingDeps(resolveCheckout(server1)).map((d) => [d.dir, d.name, d.target])).toEqual([
      ['', 'robot-lib', robotLib1],
      ['lib', '@x/robot-lib', robotLib1],
    ])

    // What pnpm leaves in a slot: links resolved from its folder, into `<parent>.wt/robot/lib` (missing).
    mkdirSync(join(server1, 'node_modules'))
    mkdirSync(join(server1, 'lib', 'node_modules', '@x'), { recursive: true })
    symlinkSync(join(dirname(server1), 'robot', 'lib'), join(server1, 'node_modules', 'robot-lib'), 'junction')
    const env = gitSlot(server1, 'env')
    expect(env.status, env.out).toBe(0)
    expect(normalize(join(server1, 'node_modules', 'robot-lib'))).toBe(robotLib1)
    expect(normalize(join(server1, 'lib', 'node_modules', '@x', 'robot-lib'))).toBe(robotLib1)
    expect(existsSync(join(server1, 'node_modules', 'server-lib'))).toBe(false)
    expect(gitSlot(server1, 'env').out).not.toContain('robot-lib ->')

    expect(gitSlot(server1, 'link', 'robot').status).toBe(0)
    expect(normalize(join(server1, 'node_modules', 'robot-lib'))).toBe(normalize(join(robot, 'lib')))
    expect(gitSlot(server1, 'link', 'robot-1').status).toBe(0)
    expect(normalize(join(server1, 'lib', 'node_modules', '@x', 'robot-lib'))).toBe(robotLib1)
  }, 30_000)

  it('renumbers the slots of git-slot < 7 once, each keeping its ports, and acts on nothing before', () => {
    const old = workspace({
      api: { services: { api: { port: 3001 } }, env: { PORT: '{port:api}', APP_URL: '{url:app/app}' } },
      app: { services: { app: { port: 4100 } }, env: { PORT: '{port:app}', API_URL: '{url:api/api}', API_DIR: '{dir:api}' } },
    })
    const api = old.main('api')
    const app = old.main('app')
    // The v6 layout: the first slot is `-2`, links name slot numbers from 2, markers at version 2.
    for (const [main, other] of [[api, 'app'], [app, 'api']] as const) {
      for (const n of [2, 3]) {
        sh(main, 'git', 'worktree', 'add', '--quiet', '--detach', slotPath(main, n))
        writeFileSync(markerPath(slotPath(main, n)), JSON.stringify({ version: 2, branch: null, lastSession: null, links: n === 3 ? { [other]: 3 } : {} }))
      }
    }
    expect(gitSlot(api, 'env').out).toContain('api-2, api-3 still numbered from 2')
    expect(gitSlot(api, 'list').out).toContain('run `git-slot renumber`')

    const r = gitSlot(api, 'renumber')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('app: renumber it too')
    expect(existsSync(slotPath(api, 3))).toBe(false)
    expect(readMarker(slotPath(api, 2))).toMatchObject({ version: 3, links: { app: 2 } })
    expect(readBlock(slotPath(api, 1)).PORT).toBe('3011')
    expect(readBlock(slotPath(api, 2)).PORT).toBe('3021')

    expect(gitSlot(app, 'renumber').status).toBe(0)
    expect(readBlock(slotPath(app, 2))).toEqual({ PORT: '4120', API_URL: 'http://localhost:3021', API_DIR: slotPath(api, 2) })
    expect(readBlock(slotPath(api, 2)).APP_URL).toBe('http://localhost:4120')
    expect(gitSlot(api, 'renumber').out).toContain('nothing to renumber')
    expect(gitSlot(api, 'env').status).toBe(0)
  }, 20_000)
})
