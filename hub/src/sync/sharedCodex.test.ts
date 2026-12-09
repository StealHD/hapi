import { describe, expect, it } from 'bun:test'
import { MACHINE_CAPABILITIES } from '@hapi/protocol'
import type { Metadata } from '@hapi/protocol/types'
import { SessionControlError } from '@hapi/protocol/rpcMethods'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'
import type { RpcGateway } from './rpcGateway'

function fixture() {
    const store = new Store(':memory:')
    const io = { of: () => ({ to: () => ({ emit() {} }) }) }
    const engine = new SyncEngine(store, io as never, new RpcRegistry(), { broadcast() {} } as never)
    const metadata: Metadata = { path: '/tmp/work', host: 'test', machineId: 'machine', hostPid: 42, flavor: 'codex',
        capabilities: { concurrentClients: true, conversationHistory: { forkCurrent: true, forkAtMessage: true } } }
    const create = (name: string, more: Partial<Metadata> = {}) => {
        const session = engine.getOrCreateSession(name, { ...metadata, codexSessionId: `native-${name}`, ...more }, { controlledByUser: false }, 'default')
        engine.handleSessionAlive({ sid: session.id, time: Date.now() })
        engine.handleSessionReady({ sid: session.id, time: Date.now() })
        return session
    }
    return { store, engine, create, rpc: (engine as unknown as { rpcGateway: RpcGateway }).rpcGateway }
}

const desktop = { home: 'a'.repeat(64), createdAt: 0, updatedAt: 0, mode: 'background' } as const

describe('shared Codex hub binding', () => {
    it('restores the generated fork summary after child startup replaces provisional metadata', async () => {
        const { store, engine, create, rpc } = fixture()
        try {
            const source = create('source', { name: 'Source title' })
            rpc.forkConversation = async () => ({ nativeSessionId: 'native-child' })
            rpc.spawnSession = async (...args) => {
                const childId = args[12]!
                const child = store.sessions.getSession(childId)!
                store.sessions.updateSessionMetadata(childId, {
                    path: '/tmp/work', host: 'test', machineId: 'machine', flavor: 'codex',
                    codexSessionId: 'native-child'
                }, child.metadataVersion, 'default')
                ;(engine as unknown as { sessionCache: { refreshSession(id: string): void } })
                    .sessionCache.refreshSession(childId)
                engine.handleSessionAlive({ sid: childId, time: Date.now() })
                engine.handleSessionReady({ sid: childId, time: Date.now() })
                return { type: 'success', sessionId: childId }
            }
            const result = await engine.forkConversation(source.id, 'default')
            expect(result.type).toBe('success')
            if (result.type !== 'success') throw new Error(result.message)
            expect(engine.getSession(result.sessionId)?.metadata?.summary?.text).toBe('Fork: Source title')
        } finally { engine.stop() }
    })

    it('allows Codex historical forks while thinking but retains other history guards', async () => {
        const { store, engine, create, rpc } = fixture()
        try {
            const source = create('source', { conversationHistoryPoints: { boundary: true } })
            const child = create('child', { forkedFrom: source.id })
            store.messages.addMessage(source.id, { role: 'user', content: 'boundary' }, 'boundary')
            store.messages.markMessagesInvoked(source.id, ['boundary'], Date.now())
            engine.handleSessionAlive({ sid: source.id, time: Date.now(), thinking: true })
            let calls = 0
            rpc.forkConversation = async () => { calls++; return { nativeSessionId: 'native-child', sessionId: child.id } }
            expect(await engine.forkConversation(source.id, 'default', 'boundary')).toEqual({ type: 'success', sessionId: child.id })
            expect(engine.getSession(source.id)?.thinking).toBe(true)
            expect(await engine.forkConversation(source.id, 'default')).toMatchObject({ type: 'error', message: 'Session is busy' })
            expect(await engine.rewindConversation(source.id, 'default', 'boundary')).toMatchObject({ type: 'error', message: 'Session is busy' })
            store.messages.addMessage(source.id, { role: 'user', content: 'queued' }, 'queued')
            expect(await engine.forkConversation(source.id, 'default', 'boundary')).toMatchObject({ type: 'error', message: 'Session has queued messages' })
            expect(calls).toBe(1)
        } finally { engine.stop() }
    })
    it('guards plan actions by namespace and runtime, leaving stale-plan and retry validation to CLI', async () => {
        const { engine, create, rpc } = fixture()
        try {
            const source = create('source')
            const unsupported = create('other', { flavor: 'claude' })
            const calls: string[][] = []
            rpc.implementCodexPlan = async (...args) => { calls.push(args); return { ok: true } }
            expect(await engine.implementCodexPlan(source.id, 'other-namespace', 'plan')).toMatchObject({ ok: false })
            expect(await engine.implementCodexPlan(unsupported.id, 'default', 'plan')).toMatchObject({ ok: false })
            expect(calls).toHaveLength(0)
            // The hub can lag the native plan state, including after an accepted action's lost reply.
            expect(await engine.implementCodexPlan(source.id, 'default', 'plan')).toEqual({ ok: true })
            expect(calls).toEqual([[source.id, 'plan']])
        } finally { engine.stop() }
    })

    it('uses the already-bound fork child without spawning a second engine', async () => {
        const { engine, create, rpc } = fixture()
        try {
            const source = create('source', { name: 'Source title' }); const child = create('child', { forkedFrom: source.id })
            rpc.forkConversation = async () => ({ nativeSessionId: 'native-child', sessionId: child.id })
            expect(await engine.forkConversation(source.id, 'default')).toEqual({ type: 'success', sessionId: child.id })
            expect(engine.getSession(source.id)?.metadata?.codexSessionId).toBe('native-source')
            expect(engine.getSession(child.id)?.metadata?.summary?.text).toBe('Fork: Source title')
        } finally { engine.stop() }
    })
    it('clear returns a new root without superseding other clients and mode switching is inapplicable', async () => {
        const { engine, create, rpc } = fixture()
        try {
            const source = create('source'); const child = create('child')
            rpc.clearConversation = async () => ({ sessionId: child.id })
            expect(await engine.clearConversation(source.id, 'default')).toEqual({ sessionId: child.id })
            expect(engine.getSession(source.id)?.metadata?.supersededBySessionId).toBeUndefined()
            await expect(engine.switchSession(source.id, 'remote')).rejects.toThrow('control_mode_not_applicable')
            await expect(engine.clearConversation(source.id, 'other-namespace')).rejects.toThrow()
        } finally { engine.stop() }
    })

    it('keeps a desktop permission confirmation through metadata updates and blocks immediate send if it changed', async () => {
        const { store, engine, create, rpc } = fixture()
        try {
            const source = create('desktop', { codexDesktop: desktop })
            rpc.requestSessionConfig = async (_id, config) => ({ applied: config })
            await engine.applySessionConfig(source.id, { permissionMode: 'read-only' })
            const stored = store.sessions.getSession(source.id)!
            expect(stored.metadata).toMatchObject({ codexDesktopPermissionConfirmation: 'read-only' })
            const { codexDesktopPermissionConfirmation: _ignored, ...runnerMetadata } = stored.metadata as Metadata
            store.sessions.updateSessionMetadata(source.id, runnerMetadata, stored.metadataVersion, 'default')
            engine.handleSessionAlive({ sid: source.id, time: Date.now() + 100, permissionMode: 'default' })

            let checks = 0
            rpc.checkCodexDesktopPermission = async (_id, permission) => {
                checks++
                if (permission !== 'default') {
                    throw new SessionControlError('desktop_permission_changed', 'Confirm the new permission before sending')
                }
            }
            const message = { text: 'run it', localId: 'first-message' }
            await expect(engine.sendMessage(source.id, message)).rejects.toMatchObject({ code: 'desktop_permission_changed' })
            expect(store.messages.getLocalMessageStates(source.id, [message.localId])).toEqual([])
            expect(store.sessions.getSession(source.id)?.metadata).toMatchObject({ codexDesktopPermissionConfirmation: 'read-only' })

            await engine.sendMessage(source.id, { text: 'schedule', localId: 'future', scheduledAt: Date.now() + 60_000 })
            expect(checks).toBe(1)
            expect(store.sessions.getSession(source.id)?.metadata).toMatchObject({ codexDesktopPermissionConfirmation: 'read-only' })

            await engine.applySessionConfig(source.id, { permissionMode: 'default' })
            await engine.sendMessage(source.id, message)
            await engine.sendMessage(source.id, message)
            expect(checks).toBe(2)
            expect(store.messages.getLocalMessageStates(source.id, [message.localId])).toHaveLength(1)
            expect(store.sessions.getSession(source.id)?.metadata).not.toHaveProperty('codexDesktopPermissionConfirmation')
        } finally { engine.stop() }
    })

    it('keeps offline desktop permissions unchanged while ordinary offline configuration is allowed', async () => {
        const { store, engine } = fixture()
        try {
            const source = engine.getOrCreateSession('offline', {
                path: '/tmp/work', host: 'test', flavor: 'codex', codexSessionId: 'offline-thread', codexDesktop: desktop
            }, null, 'default')
            await expect(engine.applySessionConfig(source.id, { permissionMode: 'read-only' }))
                .rejects.toMatchObject({ code: 'session_inactive' })
            expect(store.sessions.getSession(source.id)?.metadata).not.toHaveProperty('preferredPermissionMode')
            expect(store.sessions.getSession(source.id)?.metadata).not.toHaveProperty('codexDesktopPermissionConfirmation')
        } finally { engine.stop() }
    })

    it('renews an active desktop session while a phone owns the background worker', async () => {
        const { engine, create, rpc } = fixture()
        try {
            engine.getOrCreateMachine('machine', {
                host: 'test', platform: 'darwin', happyCliVersion: '0.0.0',
                capabilities: [MACHINE_CAPABILITIES.CodexDesktop]
            }, null, 'default')
            engine.handleMachineAlive({ machineId: 'machine', time: Date.now() })
            const source = create('desktop', { codexDesktop: desktop })
            const watched: string[] = []
            rpc.watchCodexDesktop = async id => { watched.push(id) }
            await engine.watchCodexDesktop(source.id, 'default')
            expect(watched).toEqual([source.id])
        } finally { engine.stop() }
    })
})
