import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { MACHINE_CAPABILITIES, toSessionSummary } from '@hapi/protocol'
import type { Machine } from '@hapi/protocol/types'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'
import type { RpcGateway } from './rpcGateway'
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

function fixture(onDelivery?: (room: string) => void) {
    const store = new Store(':memory:')
    const io = { of: (ns: string) => ({ adapter: { rooms: new Map() }, to: (room: string) => ({
        emit(event: string, data: { body?: { t?: string } }) {
            if (ns === '/cli' && event === 'update' && data?.body?.t === 'new-message') onDelivery?.(room)
        }
    }) }) }
    const engine = new SyncEngine(store, io as never, new RpcRegistry(), { broadcast() {} } as never)
    const sessions = (engine as unknown as { sessionCache: SessionCache }).sessionCache
    const close = () => { engine.stop(); store.close() }
    return { store, engine, sessions, close }
}

describe('Codex desktop index', () => {
    it('opens one of 42 existing Windows project rows by ID, leaves an active session alone and fails closed on downgrade', async () => {
        const { store, engine, sessions, close } = fixture()
        try {
            const ns = 'member'
            const pc = 'windows'
            const path = 'D:\\示例 项目'
            const projects = [{ id: 'official', name: 'Test', roots: [path] }]
            const catalog = { home, projects }
            const metadata = { host: pc, platform: 'win32', happyCliVersion: 'test', workspaceRoots: [path],
                workspaceRootsRestricted: true, projectIndexHome: home, codexProjects: catalog,
                projectIndexStatus: { home, state: 'ready' }, capabilities: [MACHINE_CAPABILITIES.CodexProjectIndex] }
            const register = (enabled: boolean) => {
                engine.getOrCreateMachine(pc, enabled ? { ...metadata,
                    capabilities: [...metadata.capabilities, MACHINE_CAPABILITIES.WindowsCodexDesktop] } : metadata, null, ns)
                engine.handleMachineAlive({ machineId: pc, time: Date.now() })
                return engine.getMachineByNamespace(pc, ns)!
            }
            const other = engine.getOrCreateSession('active', { path, host: pc, flavor: 'codex', machineId: pc,
                codexSessionId: randomUUID() }, null, ns)
            engine.handleSessionAlive({ sid: other.id, time: Date.now() })
            const threads = Array.from({ length: 42 }, () => ({ ...thread(2), cwd: path, projectId: 'official' }))
            const index = new DesktopIndex(store, sessions, {
                async codexDesktop() { throw new Error('Must not replace the project index') },
                async codexProjectIndex() { return { ...catalog, threads } },
            }, { ...noopMachines, getMachineByNamespace: (id, namespace) => engine.getMachineByNamespace(id, namespace) })
            await index.sync(register(false))
            const ids = () => engine.getSessionsByNamespace(ns).map(s => s.id).sort()
            const before = ids()
            expect(before).toHaveLength(43)
            const selected = engine.getSessionsByNamespace(ns).find(s => s.metadata?.codexSessionId === threads[0]!.id)!
            expect(await engine.resumeSession(selected.id, ns)).toMatchObject({ code: 'resume_unavailable' })
            const calls: unknown[] = []
            const rpc = (engine as unknown as { rpcGateway: RpcGateway }).rpcGateway
            rpc.codexDesktop = async (id, request) => {
                calls.push([id, request])
                engine.handleSessionAlive({ sid: selected.id, time: Date.now() })
                engine.handleSessionReady({ sid: selected.id, time: Date.now() })
                return true
            }
            await index.sync(register(true))
            expect(ids()).toEqual(before)
            expect(calls).toHaveLength(0)
            expect(engine.canControlProject(selected)).toBe(true)
            engine.handleMachineAlive({ machineId: pc, time: Date.now(), desktopActivity: { home, running: [threads[0]!.id] } })
            expect(engine.getSession(selected.id)?.desktopRunning).toBe(true)
            await expect(engine.watchCodexDesktop(selected.id, 'unrelated')).rejects.toThrow()
            await Promise.all([engine.watchCodexDesktop(selected.id, ns), engine.watchCodexDesktop(selected.id, ns)])
            expect(calls).toEqual([[pc, { action: 'open', sessionId: selected.id, threadId: threads[0]!.id, home }]])
            expect(engine.getSession(other.id)?.active).toBe(true)
            expect(engine.getSession(other.id)?.metadata?.codexDesktop).toBeUndefined()
            expect(engine.getSession(selected.id)?.metadata?.codexDesktop?.projectIndex).toBe(true)
            register(false)
            await expect(engine.watchCodexDesktop(selected.id, ns)).rejects.toThrow()
            await expect(engine.sendMessage(selected.id, { text: 'denied' })).rejects.toThrow('read-only')
            await expect(engine.abortSession(selected.id)).rejects.toThrow('read-only')
            await expect(engine.checkPermissionControl(selected.id, 'old')).rejects.toThrow('read-only')
            expect(await engine.steerQueuedMessage(selected.id, 'old')).toMatchObject({ status: 'failed' })
            expect(store.messages.getAllMessages(selected.id)).toHaveLength(0)
            expect(ids()).toEqual(before)
            index.stop()
        } finally { close() }
    })

    it.each(['same', 'changed', 'stale', 'missing'] as const)(
        'pins Windows follow-up retries to the displayed turn: %s', async scenario => {
            const { engine, store, close } = fixture()
            try {
                const path = 'D:\\Test'
                engine.getOrCreateMachine('pc', {
                    host: 'pc', platform: 'win32', happyCliVersion: 'test', workspaceRoots: [path],
                    workspaceRootsRestricted: true, projectIndexHome: home, projectIndexStatus: { state: 'ready', home },
                    codexProjects: { home, projects: [{ id: 'p', name: 'Test', roots: [path] }] },
                    capabilities: [MACHINE_CAPABILITIES.CodexProjectIndex, MACHINE_CAPABILITIES.WindowsCodexDesktop]
                }, null, 'member')
                engine.handleMachineAlive({ machineId: 'pc', time: Date.now() })
                const row = engine.getOrCreateSession('input', {
                    path, host: 'pc', flavor: 'codex', machineId: 'pc', codexSessionId: randomUUID(),
                    codexDesktop: { home, projectIndex: true, mode: 'background', projectId: 'p', updatedAt: 1, createdAt: 1 }
                }, { requests: {}, completedRequests: {}, steeringActive: true, codexActiveTurnId: 'A' }, 'member')
                engine.handleSessionAlive({ sid: row.id, time: Date.now(), thinking: true })
                const targets: Array<string | undefined> = []
                engine['rpcGateway'].steerQueuedMessage = async (id, _local, options) => {
                    targets.push(options?.expectedTurnId)
                    if (scenario === 'changed') engine.getSession(id)!.agentState!.codexActiveTurnId = 'B'
                    return { steered: false, error: 'Message not queued' }
                }
                const expectedTurnId = scenario === 'missing' ? undefined : scenario === 'stale' ? 'before' : 'A'
                await engine.sendMessage(row.id, { text: 'clarify', deliveryMode: 'steer', localId: 'one', expectedTurnId })
                await engine['followUpSteerChains'].get(row.id)
                expect(targets).toEqual(scenario === 'same' ? ['A', 'A'] : scenario === 'changed' ? ['A'] : [])
                expect(store.messages.getUninvokedLocalMessages(row.id).map(m => m.localId)).toEqual(['one'])
                expect(await engine.steerQueuedMessage(row.id, 'one', { expectedTurnId: 'old' })).toMatchObject({ status: 'failed' })
                expect(await engine.steerQueuedMessage(row.id, 'one')).toMatchObject({ status: 'failed' })
                expect(targets.length).toBe(scenario === 'same' ? 2 : scenario === 'changed' ? 1 : 0)
            } finally { close() }
        })

    it.each(['downgrade', 'project removed', 'home changed', 'offline'] as const)(
        'revalidates Windows mature and reconnect delivery after %s, without delaying Mac rows', reason => {
            const sent: string[] = []
            const { store, engine, close } = fixture(room => sent.push(room))
            try {
                const ns = 'member'
                const path = 'D:\\Test'
                const pc = 'windows'
                const metadata = { host: pc, platform: 'win32', happyCliVersion: 'test', workspaceRoots: [path],
                    workspaceRootsRestricted: true, projectIndexHome: home,
                    codexProjects: { home, projects: [{ id: 'p', name: 'Test', roots: [path] }] },
                    projectIndexStatus: { state: 'ready', home },
                    capabilities: [MACHINE_CAPABILITIES.CodexProjectIndex, MACHINE_CAPABILITIES.WindowsCodexDesktop] }
                const register = () => {
                    engine.getOrCreateMachine(pc, metadata, null, ns)
                    engine.handleMachineAlive({ machineId: pc, time: Date.now() })
                }
                register()
                const desktop = { home, updatedAt: 1, createdAt: 1 }
                const win = engine.getOrCreateSession('win', { path, host: pc, machineId: pc, flavor: 'codex',
                    codexSessionId: randomUUID(), codexDesktop: { ...desktop, projectIndex: true, projectId: 'p' } }, null, ns)
                const mac = engine.getOrCreateSession('mac', { path: '/work', host: 'mac', machineId: 'mac',
                    flavor: 'codex', codexSessionId: randomUUID(), codexDesktop: desktop }, null, ns)
                const payload = { role: 'user', content: { type: 'text', text: 'scheduled' } }
                for (const session of [win, mac]) {
                    engine.handleSessionAlive({ sid: session.id, time: Date.now() })
                    store.messages.addMessage(session.id, payload, 'scheduled-'+session.id, Date.now() - 100)
                }
                const read = (id: string) => engine.getDeliverableMessagesAfter(id, { afterSeq: 0, limit: 10, now: Date.now() })
                expect(read(win.id)).toHaveLength(1)
                if (reason === 'offline') engine['machineCache'].expireInactive(Date.now() + 50_000)
                else engine.getOrCreateMachine(pc, { ...metadata, ...(reason === 'downgrade'
                    ? { capabilities: [MACHINE_CAPABILITIES.CodexProjectIndex] }
                    : reason === 'home changed' ? { projectIndexHome: 'b'.repeat(64) } : { workspaceRoots: [] }) }, null, ns)
                expect(engine.canControlProject(win)).toBe(false)
                engine['expireInactive']()
                expect(sent).toEqual(['session:' + mac.id])
                expect(read(win.id)).toEqual([])
                expect(read(mac.id)).toHaveLength(1)
                expect(store.messages.getMatureScheduledMessages(Date.now())).toHaveLength(2)
                register()
                sent.length = 0
                engine['expireInactive']()
                expect(sent.filter(room => room === 'session:' + win.id)).toHaveLength(1)
                expect(read(win.id)).toHaveLength(1)
                store.messages.markMessagesInvoked(win.id, ['scheduled-' + win.id], Date.now())
                engine['expireInactive']()
                expect(sent.filter(room => room === 'session:' + win.id)).toHaveLength(1)
            } finally { close() }
        })

    it('reports native execution without activating, reading, touching or controlling a session', () => {
        const { engine, sessions, store, close } = fixture()
        try {
            const id = randomUUID()
            engine.getOrCreateMachine(machine.id, machine.metadata!, null, machine.namespace)
            const report = (running: string[], at = Date.now()) => engine.handleMachineAlive({
                machineId: machine.id, time: at, desktopActivity: { home, running }
            })
            const create = (key: string, owner: string, root = home, namespace = machine.namespace) =>
                engine.getOrCreateSession(key, { path: '/work', machineId: owner, host: 'mac', flavor: 'codex',
                    codexSessionId: id, codexDesktop: { home: root, createdAt: 1, updatedAt: 1 } }, null, namespace)
            const row = create('desktop', machine.id)
            const other = create('other', 'another')
            const wrongHome = create('moved', machine.id, 'b'.repeat(64))
            const elsewhere = create('tenant', machine.id, home, 'other')
            const before = [row.updatedAt, row.activeAt, row.metadataVersion]
            const changes: unknown[] = []
            engine.subscribe(event => {
                if (event.type === 'session-updated' && event.sessionId === row.id) changes.push(event.data)
            })
            report([id], Date.now() - 60_000)
            report(['bad'])
            expect(changes).toEqual([])
            report([id])
            report([id])
            expect(changes).toEqual([{ desktopRunning: true }])
            expect(toSessionSummary(engine.getSession(row.id)!)).toMatchObject({
                desktopRunning: true, active: false, thinking: false
            })
            for (const excluded of [other, wrongHome, elsewhere]) expect(engine.getSession(excluded.id)?.desktopRunning).toBeFalsy()
            expect(store.messages.getAllMessages(row.id)).toHaveLength(0)
            expect([row.updatedAt, row.activeAt, row.metadataVersion]).toEqual(before)
            sessions.refreshSession(row.id)
            expect(engine.getSession(row.id)?.desktopRunning).toBe(true)
            report([])
            expect(changes.at(-1)).toEqual({ desktopRunning: false })
            report([id])
            sessions.expireInactive(Date.now() + 46_000)
            expect(engine.getSession(row.id)?.desktopRunning).toBe(false)
            report([id])
            expect(engine.getSession(row.id)?.desktopRunning).toBe(true)
        } finally { close() }
    })

    it('accepts a status arriving before the index but excludes archives and project-only rows', () => {
        const { engine, close } = fixture()
        try {
            const id = randomUUID()
            engine.getOrCreateMachine(machine.id, machine.metadata!, null, machine.namespace)
            engine.handleMachineAlive({ machineId: machine.id, time: Date.now(), desktopActivity: { home, running: [id] } })
            for (const key of ['native', 'archived', 'projectIndex', 'missing']) {
                const session = engine.getOrCreateSession(key, { path: '/work', machineId: machine.id, host: 'mac',
                    flavor: 'codex', codexSessionId: id, ...(key === 'archived' ? { lifecycleState: 'archived' as const } : {}),
                    codexDesktop: { home, createdAt: 1, updatedAt: 1, missing: key === 'missing',
                        ...(key === 'projectIndex' ? { projectIndex: true as const } : {}) } }, null, machine.namespace)
                expect(!!session.desktopRunning).toBe(key === 'native')
            }
        } finally { close() }
    })

    it('indexes a confirmed member’s official directory outside its execution root without reading chat bodies', async () => {
        const { store, engine, sessions, close } = fixture()
        try {
            const pc = { ...machine, id: 'pc', metadata: { ...machine.metadata!, platform: 'win32',
                capabilities: [MACHINE_CAPABILITIES.CodexProjectIndex], projectIndexHome: home,
                workspaceRoots: ['/permitted-to-execute'] } }
            const sample = thread(10)
            let source: string | null = home
            let calls = 0
            const index = new DesktopIndex(store, sessions, {
                async codexDesktop() { throw new Error('legacy RPC should not run') },
                async codexProjectIndex(_, request) {
                    expect(request.action).toBe('index')
                    calls++
                    return { home, projects, threads: [sample] }
                }
            }, { ...noopMachines, getMachineByNamespace: (id, namespace) => id === pc.id && namespace === pc.namespace
                ? { ...pc, metadata: { ...pc.metadata, projectIndexHome: source } } : undefined })
            await index.sync(pc)
            await index.sync(pc)
            const rows = engine.getSessionsByNamespace(pc.namespace)
            expect(rows).toHaveLength(1)
            expect(rows[0]?.metadata?.codexDesktop?.projectIndex).toBe(true)
            expect(store.messages.getAllMessages(rows[0]!.id)).toHaveLength(0)
            expect(engine.getSessionsByNamespace('different-member')).toHaveLength(0)
            source = null
            await index.sync({ ...pc, metadata: { ...pc.metadata, projectIndexHome: null } })
            expect(calls).toBe(2)
        } finally { close() }
    })

    it('serves history through the original member and device only while its source is selected', async () => {
        const { engine, close } = fixture()
        try {
            const metadata = { ...machine.metadata!, capabilities: [MACHINE_CAPABILITIES.CodexProjectIndex], projectIndexHome: home }
            engine.getOrCreateMachine('pc', metadata, null, 'member')
            engine.handleMachineAlive({ machineId: 'pc', time: Date.now() })
            const id = randomUUID()
            const session = engine.getOrCreateSession('history-fixture', { machineId: 'pc', host: 'pc', flavor: 'codex', path: '/official',
                codexSessionId: id, codexDesktop: { home, projectIndex: true, updatedAt: 1, createdAt: 1 } }, null, 'member')
            let calls = 0
            const rpc = (engine as unknown as { rpcGateway: { codexProjectIndex: (machineId: string, request: unknown) => Promise<unknown> } }).rpcGateway
            rpc.codexProjectIndex = async (machineId, request) => {
                expect(machineId).toBe('pc')
                expect(request).toEqual({ action: 'history', sessionId: session.id, threadId: id, home, cursor: 'p2' })
                calls++
                return { messages: [{ role: 'user', text: 'fixture' }], nextCursor: null }
            }
            await expect(engine.readProjectHistory(session.id, 'another-member')).rejects.toThrow('unavailable')
            expect(await engine.readProjectHistory(session.id, 'member', 'p2')).toMatchObject({ messages: [{ text: 'fixture' }] })
            engine.getOrCreateMachine('pc', { ...metadata, projectIndexHome: null }, null, 'member')
            await expect(engine.readProjectHistory(session.id, 'member')).rejects.toThrow('unavailable')
            expect(calls).toBe(1)
        } finally { close() }
    })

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
