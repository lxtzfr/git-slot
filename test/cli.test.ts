import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { readBlock, readMarker, slotPath } from '../src/index.js'
import { gitSlot, sh, workspace } from './helpers.js'

// A ticket over 2 repos: web reads the server's URL, the server the web's.
const ws = workspace({
  server: { services: { api: { port: 3001 } }, env: { PORT: '{port:api}', WEB_URL: '{url:web/web}' } },
  web: { services: { web: { port: 4100 } }, env: { PORT: '{port:web}', API_URL: '{url:server/api}' } },
})
const server = ws.main('server')
const web = ws.main('web')
const server2 = slotPath(server, 2)
const web2 = slotPath(web, 2)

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
    expect(existsSync(server2)).toBe(false)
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
    expect(readBlock(server2)).toEqual({ PORT: '3011', WEB_URL: 'http://localhost:4100' })

    const r = gitSlot(web, 'new', '5-x', '--new-slot', '--link', 'server-2')
    expect(r.status, r.out).toBe(0)
    expect(readBlock(web2)).toEqual({ PORT: '4110', API_URL: 'http://localhost:3011' })
    expect(readMarker(web2)).toMatchObject({ version: 2, branch: '5-x', links: { server: 2 } })
    expect(readMarker(server2).links).toEqual({ web: 2 })
    expect(readBlock(server2).WEB_URL).toBe('http://localhost:4110')
  })

  it('lists the slots with their branch and links', () => {
    const out = gitSlot(server, 'list').out
    expect(out).toMatch(/server-2\s+5-x\s+clean\s+web-2/)
  })

  it('refuses slot commands outside the main checkout', () => {
    expect(gitSlot(server2, 'free', 'server-2').out).toContain('run it from the main checkout')
  })

  it('frees a slot: its links and their links back are gone', () => {
    const r = gitSlot(server, 'free', 'server-2')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('`git-slot new 5-x --slot` takes it back')
    expect(readMarker(server2)).toMatchObject({ branch: null, links: {} })
    expect(readMarker(web2).links).toEqual({})
    expect(readBlock(web2).API_URL).toBe('http://localhost:3001')
    expect(sh(server2, 'git', 'branch', '--list', '5-x')).toContain('5-x')
  })

  it('reuses a free slot for the next ticket, started from the local default branch when it is ahead', () => {
    sh(server, 'git', 'commit', '--quiet', '--allow-empty', '-m', 'landed, not pushed')
    const r = gitSlot(server, 'new', '6-y', '--slot')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('reusing server-2')
    expect(r.out).toContain('starting from the local main: 1 commit(s) not pushed yet')
    expect(sh(server2, 'git', 'log', '-1', '--format=%s', '6-y')).toBe('landed, not pushed')
  })

  it('merges a done ticket with a merge commit and frees its slot', () => {
    writeFileSync(join(web2, 'feature.txt'), 'x\n')
    sh(web2, 'git', 'add', 'feature.txt')
    sh(web2, 'git', 'commit', '--quiet', '-m', '#5: feature')
    writeFileSync(join(web2, 'feature.txt'), 'y\n')
    sh(web2, 'git', 'commit', '--quiet', '-am', '#5: feature, second step')
    const r = gitSlot(web, 'done', 'web-2')
    expect(r.status, r.out).toBe(0)
    expect(existsSync(join(web, 'feature.txt'))).toBe(true)
    expect(sh(web, 'git', 'log', '-1', '--format=%s %P')).toMatch(/^#5: Merge branch '5-x' \w+ \w+$/)
    expect(sh(web, 'git', 'log', '-1', '--format=%b')).toBe('Closes #5')
    expect(sh(web, 'git', 'ls-remote', '--heads', 'origin', '5-x')).toBe('')
    expect(readMarker(web2).branch).toBeNull()
  })

  it('fast-forwards a one-commit ticket from the slot while the main checkout is busy on another branch, leaving it alone', () => {
    writeFileSync(join(server2, 'api.txt'), 'x\n')
    sh(server2, 'git', 'add', 'api.txt')
    sh(server2, 'git', 'commit', '--quiet', '-m', '#6: api')
    sh(server, 'git', 'switch', '--quiet', '-c', 'other')
    writeFileSync(join(server, 'wip.txt'), 'wip\n')

    const r = gitSlot(server, 'done', 'server-2')
    expect(r.status, r.out).toBe(0)
    expect(r.out).toContain('main checkout on other: not updated')
    expect(r.out).toContain('--ff-only')
    expect(sh(server, 'git', 'branch', '--show-current')).toBe('other')
    expect(readFileSync(join(server, 'wip.txt'), 'utf-8')).toBe('wip\n')
    sh(server, 'git', 'fetch', '--quiet', 'origin')
    expect(sh(server, 'git', 'log', '-1', '--format=%s %P', 'origin/main')).toMatch(/^#6: api \w+$/)
    expect(sh(server, 'git', 'log', '-1', '--format=%b', 'origin/main')).toBe('Closes #6')
    expect(sh(server, 'git', 'branch', '--list', '6-y')).toBe('')
    expect(readMarker(server2).branch).toBeNull()
  })

  it('gives a conflicting ticket back to its slot, nothing pushed', () => {
    expect(gitSlot(server, 'new', '7-z', '--slot').status).toBe(0)
    writeFileSync(join(server2, 'api.txt'), 'slot\n')
    sh(server2, 'git', 'commit', '--quiet', '-am', '#7: slot side')
    const other = slotPath(server, 3)
    sh(server, 'git', 'worktree', 'add', '--quiet', '--detach', other, 'origin/main')
    writeFileSync(join(other, 'api.txt'), 'main\n')
    sh(other, 'git', 'commit', '--quiet', '-am', 'main side')
    sh(other, 'git', 'push', '--quiet', 'origin', 'HEAD:main')
    const pushed = sh(other, 'git', 'rev-parse', 'HEAD')

    const r = gitSlot(server, 'done', 'server-2')
    expect(r.status).toBe(1)
    expect(r.out).toContain('7-z not merged')
    expect(sh(server2, 'git', 'branch', '--show-current')).toBe('7-z')
    expect(sh(server2, 'git', 'status', '--porcelain')).toBe('')
    expect(sh(server, 'git', 'ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0]).toBe(pushed)
  })

  it('keeps a hand-written override below the block', () => {
    writeFileSync(join(web, '.env.local'), `${readFileSync(join(web, '.env.local'), 'utf-8')}API_URL=http://localhost:9999\n`)
    expect(gitSlot(web, 'env').status).toBe(0)
    expect(readFileSync(join(web, '.env.local'), 'utf-8').trim().split('\n').at(-1)).toBe('API_URL=http://localhost:9999')
  })

  it('removes a slot', () => {
    expect(gitSlot(web, 'remove', 'web-2').status).toBe(0)
    expect(existsSync(web2)).toBe(false)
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
})
