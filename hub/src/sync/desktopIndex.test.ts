import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { MACHINE_CAPABILITIES } from '@hapi/protocol'
import type { Machine } from '@hapi/protocol/types'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'
import { DesktopIndex } from './desktopIndex'
import type { SessionCache } from './sessionCache'
import type { MachineCache } from './machineCache'

const home = 'a'.repeat(64)
const projects = [{ id: 'work', name: 'Work', roots: ['/work'] }]
const noopMachines = { saveCodexProjects() {} }
const thread = (updatedAt: number) => ({ id: randomUUID(), title: 'Native title', cwd: '/work', createdAt: 1, updatedAt })
const machine = { namespace: 'local', active: true, id: 'mac',
    metadata: { host: 'mac', platform: 'darwin', happyCliVersion: 'test', capabilities: [MACHINE_CAPABILITIES.CodexDesktop] }
} as Machine

function fixture() {
    const store = new Store(':memory:')
    const io = { of: () => ({ adapter: { rooms: new Map() }, to: () => ({ emit() {} }) }) }
    const engine = new SyncEngine(store, io as never, new RpcRegistry(), { broadcast() {} } as never)
    const sessions = (engine as unknown as { sessionCache: SessionCache }).sessionCache
    const close = () => { engine.stop(); store.close() }
    return { store, engine, sessions, close }
}

describe('Codex desktop index', () => {
    it('pages past 200, adopts imports, refreshes ties, and never loads message bodies', async () => {
        const { store, engine, sessions, close } = fixture()
        try {
            const rows = Array.from({ length: 207 }, () => thread(123))
            const imported = engine.getOrCreateSession('manual', {
                machineId: machine.id, host: 'mac', flavor: 'codex', path: '/work', name: 'My rename',
                codexSessionId: rows[0].id, codexImportedAt: 42
            }, null, machine.namespace)
            const calls: number[] = []
            const index = new DesktopIndex(store, sessions, { async codexDesktop(_, request) {
                if (request.action !== 'index') throw new Error('unexpected transcript request')
                const start = Number(request.cursor ?? 0)
                calls.push(start)
                return { home, projects, threads: rows.slice(start, start + 100), oldest: 123,
                    nextCursor: start + 100 < rows.length ? String(start + 100) : null }
            } }, noopMachines)
            await index.sync(machine)
            expect(calls).toEqual([0, 100, 200])
            expect(engine.getSessions()).toHaveLength(207)
            expect(engine.getSession(imported.id)?.metadata?.name).toBe('My rename')
            expect(engine.getSession(imported.id)?.metadata?.codexDesktop?.updatedAt).toBe(123)
            expect(engine.getSessions().every(row => !row.active && !store.messages.getAllMessages(row.id).length)).toBe(true)
            const fresh = thread(124)
            rows.unshift(fresh)
            rows[205].title = 'Later title'
            await index.sync(machine)
            expect(engine.getSessions()).toHaveLength(208)
            expect(engine.getSessions().find(row => row.metadata?.codexSessionId === rows[205].id)?.metadata?.name).toBe('Later title')
            expect(calls).toHaveLength(6)
        } finally { close() }
    })

    it('isolates homes and namespaces and only marks missing rows after a complete successful scan', async () => {
        const { store, engine, sessions, close } = fixture()
        try {
            const t = thread(1)
            const scan = (key: string, threads: typeof t[], repeat = false) => new DesktopIndex(store, sessions, {
                codexDesktop: async () => ({ home: key, projects, threads, nextCursor: repeat ? 'loop' : null })
            }, noopMachines)
            await scan(home, [t]).sync({ ...machine, metadata: null })
            expect(engine.getSessions()).toHaveLength(0)
            await scan(home, [t]).sync(machine)
            await scan('b'.repeat(64), [t]).sync(machine)
            await scan(home, [t]).sync({ ...machine, namespace: 'other' })
            expect(engine.getSessions()).toHaveLength(3)
            await expect(scan(home, [], true).sync(machine)).rejects.toThrow('Repeated Codex cursor')
            expect(engine.getSessions().some(s => s.metadata?.codexDesktop?.missing)).toBe(false)
            await scan(home, []).sync(machine)
            expect(engine.getSessions().filter(s => s.metadata?.codexDesktop?.missing)).toHaveLength(1)
            await scan(home, [t]).sync(machine)
            expect(engine.getSessions()).toHaveLength(3)
            expect(engine.getSessions().some(s => s.metadata?.codexDesktop?.missing)).toBe(false)
        } finally { close() }
    })
    it('reconciles project edits without changing history, even for old chats beyond the delta window', async () => {
        const { store, engine, sessions, close } = fixture()
        try {
            const machines = (engine as unknown as { machineCache: MachineCache }).machineCache
            const saved = engine.getOrCreateMachine('mac', { ...machine.metadata, displayName: 'My Mac' }, null, 'local')
            const current = () => ({ ...machines.getMachine(saved.id)!, active: true })
            const old = { ...thread(1), cwd: '/old' }
            const main = thread(9)
            const outside = { ...thread(10), cwd: '/work/subdir' }
            let catalog = projects
            let inconsistent = false
            const later = { id: 'later', name: 'Old project', roots: ['/old'] }
            const calls: string[] = []
            const index = new DesktopIndex(store, sessions, { async codexDesktop(_, request) {
                if (request.action !== 'index') throw new Error('unexpected request')
                calls.push(request.cursor ?? 'first')
                return request.cursor
                    ? { home, projects: inconsistent ? projects : catalog, threads: [old] }
                    : { home, projects: catalog, threads: [main, outside], oldest: 2, nextCursor: 'more' }
            } }, machines)
            await index.sync(current())
            expect(engine.getSessions().map(s => s.metadata?.path)).toEqual(['/work'])
            expect(current().metadata).toMatchObject({ displayName: 'My Mac', codexProjects: { home, projects } })
            const version = current().metadataVersion
            await index.sync(current())
            expect(calls).toEqual(['first', 'more', 'first'])
            expect(current().metadataVersion).toBe(version)

            catalog = [...projects, later]
            inconsistent = true
            await expect(index.sync(current())).rejects.toThrow('projects changed')
            expect(current().metadataVersion).toBe(version)
            inconsistent = false
            await index.sync(current())
            expect(engine.getSessions()).toHaveLength(2)
            const prior = engine.getSessions().find(s => s.metadata?.path === '/old')!
            catalog = projects
            await index.sync(current())
            expect(current().metadata?.codexProjects?.projects).toEqual(projects)
            expect(engine.getSession(prior.id)?.metadata).toEqual(prior.metadata)
            catalog = [later]
            await index.sync(current())
            expect(engine.getSessions()).toHaveLength(2)
            expect(engine.getSession(prior.id)?.metadata?.codexDesktop?.missing).toBeUndefined()
        } finally { close() }
    })
})
