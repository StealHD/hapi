import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { desktopThread, readDesktopProjects } from './desktopCooperation'
import { serverArgs } from './desktopAdapter'

describe('opt-in desktop cooperation', () => {
    const row = { id: randomUUID(), cwd: '/work', name: 'Title', source: 'vscode', threadSource: null,
        updatedAt: 32, createdAt: 11, preview: 'private prompt', turns: [{ items: ['private reply'] }] }

    it('indexes only metadata of persistent user roots, including older threads without threadSource', () => {
        expect(desktopThread(row)).toEqual({ id: row.id, title: 'Title', cwd: '/work', updatedAt: 32000, createdAt: 11000 })
        expect(desktopThread({ ...row, threadSource: 'user', source: 'cli' })?.id).toBe(row.id)
        expect(desktopThread({ ...row, projectId: 'assigned' })?.projectId).toBe('assigned')
        for (const patch of [{ source: { subAgent: {} } }, { source: 'exec' }, { threadSource: 'automation' },
            { ephemeral: true }, { parentThreadId: row.id }, { attachedToThreadId: row.id },
            { archived: true }, { cwd: 'relative' }, { source: 'guardian' }]) {
            expect(desktopThread({ ...row, ...patch })).toBeUndefined()
        }
    })

    it('pages the native catalog in order and only exports authorized project roots', async () => {
        const project = (id: string, ...paths: string[]) => ({ id, name: id, metadata: { private: 'no' }, roots: paths.map(path => ({ path })) })
        const pages = [
            { data: [project('A', '/work/a', '/private'), project('internal', '/work/.codex/worktrees/0abc/foo')], nextCursor: 'second' },
            { data: [project('B', '/work/b'), project('blocked', '/private/b')] }
        ]
        const client = { request: async (method: string, params: unknown) => {
            expect(method).toBe('project/list')
            expect(params).toMatchObject({ sortKey: 'position', cursor: pages.length === 2 ? undefined : 'second' })
            return pages.shift()
        } }
        expect(await readDesktopProjects(client, async path => path.startsWith('/work/'))).toEqual([
            { id: 'A', name: 'A', roots: ['/work/a'] }, { id: 'B', name: 'B', roots: ['/work/b'] }
        ])
    })

    it('rejects malformed or looping catalogs instead of returning partial results', async () => {
        const allowed = async () => true
        await expect(readDesktopProjects({ request: async () => ({ data: [], nextCursor: 'x' }) }, allowed)).rejects.toThrow('cursor')
        await expect(readDesktopProjects({ request: async () => ({ data: [{ id: 'a', name: 'A', roots: [{ path: 'relative' }] }] }) }, allowed)).rejects.toThrow()
    })

    it('excludes automation with missing API labels without hiding older user chats', () => {
        const child = spawnSync('bun', ['-e', `
            import { Database } from 'bun:sqlite'
            import { mkdtempSync, rmSync } from 'node:fs'
            import { join } from 'node:path'
            import { tmpdir } from 'node:os'
            import { nonUserDesktopIds } from './src/codex/shared/desktopSources'
            const home = mkdtempSync(join(tmpdir(), 'hapi-desktop-sources-'))
            try {
                const check = async () => [...await nonUserDesktopIds(home, ['a', 'b', 'c', 'missing'])]
                const empty = await check()
                const db = new Database(join(home, 'state_5.sqlite'))
                try {
                    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY)')
                    const legacy = await check()
                    db.exec('ALTER TABLE threads ADD COLUMN thread_source TEXT')
                    db.exec("INSERT INTO threads VALUES ('a', 'user'), ('b', NULL), ('c', 'automation'), ('d', 'automation')")
                    console.log(JSON.stringify([empty, legacy, await check()]))
                } finally { db.close() }
            } finally { rmSync(home, { recursive: true, force: true }) }
        `], { encoding: 'utf8', timeout: 10_000 })
        expect(child.status, child.stderr).toBe(0)
        expect(JSON.parse(child.stdout)).toEqual([[], [], ['c']])
    })

    it('preserves desktop config, forwards non-server commands and replaces only stdio', () => {
        const args = ['-c', 'features.test=true', 'app-server', '--analytics-default-enabled', '-c', 'mcp_servers.x.command="a b"']
        for (const transport of [[], ['--stdio'], ['--listen', 'stdio://'], ['--listen=stdio://']]) {
            expect(serverArgs([...args, ...transport], 'unix:///test')).toEqual([...args, '--listen', 'unix:///test'])
        }
        for (const command of [['--version'], ['app-server', 'generate-ts'], ['app-server', '--print-startup-config'],
            ['app-server', '--startup-oauth'], ['app-server', '--listen', 'unix:///other']]) {
            expect(serverArgs(command, 'unix:///test')).toBeNull()
        }
    })
})
