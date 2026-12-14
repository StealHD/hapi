import { describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { MACHINE_CAPABILITIES } from '@hapi/protocol'
import { CodexDesktopRequestSchema, type CodexDesktopRequest, type Metadata } from '@hapi/protocol/schemas'
import { Hono } from 'hono'
import { RpcRegistry } from '../socket/rpcRegistry'
import { Store } from '../store'
import { createCliRoutes } from '../web/routes/cli'
import type { RpcGateway } from './rpcGateway'
import { SyncEngine } from './syncEngine'

const home = 'a'.repeat(64)
const machineId = 'mac'
const namespace = 'default'
const desktop = { home, createdAt: 1, updatedAt: 2, mode: 'desktop' } as const
const rollback = 'Native history changed outside HAPI. This view is frozen; use hapi attach --new-view for a fresh projection.'

function fixture() {
    const store = new Store(':memory:')
    const io = { of: () => ({ adapter: { rooms: new Map() }, to: () => ({ emit() {} }) }) }
    const engine = new SyncEngine(store, io as never, new RpcRegistry(), { broadcast() {} } as never)
    engine.stop() // no background index or expiry timers
    const rpc = (engine as unknown as { rpcGateway: RpcGateway }).rpcGateway
    engine.getOrCreateMachine(machineId, {
        host: 'test', platform: 'darwin', happyCliVersion: 'test', capabilities: [MACHINE_CAPABILITIES.CodexDesktop]
    }, null, namespace)
    engine.handleMachineAlive({ machineId, time: Date.now() })
    const create = (extra: Partial<Metadata> = {}) => engine.getOrCreateSession(randomUUID(), {
        flavor: 'codex', host: 'test', machineId, path: '/work', codexSessionId: randomUUID(), codexDesktop: desktop,
        conversationHistoryDiverged: true, capabilities: { concurrentClients: true, terminal: false },
        codexDesktopPermissionConfirmation: 'read-only', unknownRunnerField: 42, ...extra
    }, null, namespace)
    const source = create()
    const check = () => engine.watchCodexDesktop(source.id, namespace, true)
    const ready = () => {
        engine.handleSessionAlive({ sid: source.id, time: Date.now() })
        engine.handleSessionReady({ sid: source.id, time: Date.now() })
    }
    return { store, engine, rpc, create, source, check, ready }
}

function proof(request: CodexDesktopRequest) {
    if (request.action !== 'verify-history') throw new Error('Unexpected desktop operation')
    const { action, ...binding } = request
    return { verified: true, ...binding }
}

describe('Codex desktop history recovery', () => {
    it('rechecks just the opened row, publishes its CAS and activates the same attempt under the history lock', async () => {
        const { store, engine, rpc, create, source, check, ready } = fixture()
        try {
            const other = create()
            const before = store.sessions.getSession(source.id)!
            const events: string[] = []
            engine.subscribe(event => {
                if (event.type === 'session-updated' && event.sessionId === source.id) events.push(event.type)
            })
            const calls: CodexDesktopRequest[] = []
            rpc.codexDesktop = async (machine, request) => {
                expect(machine).toBe(machineId)
                calls.push(request)
                if (request.action === 'verify-history') {
                    expect(request).toEqual({ action: 'verify-history', sessionId: source.id, threadId: source.metadata!.codexSessionId!,
                        home, attemptId: expect.any(String), metadataVersion: source.metadataVersion })
                    expect(CodexDesktopRequestSchema.safeParse({ ...request, force: true }).success).toBe(false)
                    expect(store.sessions.getSession(source.id)).toEqual(before)
                    await expect(engine.sendMessage(source.id, { text: 'blocked' })).rejects.toThrow()
                    expect((await engine.resumeSession(source.id, namespace)).type).toBe('error')
                    return proof(request)
                }
                expect(request).toEqual({ action: 'open', sessionId: source.id, threadId: source.metadata!.codexSessionId!,
                    home, attemptId: proof(calls[0]!).attemptId })
                const current = store.sessions.getSession(source.id)!
                const { conversationHistoryDiverged, ...rest } = before.metadata as Metadata
                expect(current.metadata).toEqual(rest)
                expect(current.metadataVersion).toBe(before.metadataVersion + 1)
                expect(current.updatedAt).toBe(before.updatedAt)
                expect(events).toEqual(['session-updated'])
                ready()
                return true
            }
            await Promise.all([check(), check(), engine.watchCodexDesktop(source.id, namespace)])
            expect(calls.map(call => call.action)).toEqual(['verify-history', 'open'])
            expect(engine.getSession(source.id)?.active).toBe(true)
            expect(engine.getSession(other.id)?.metadata?.conversationHistoryDiverged).toBe(true)
            expect(store.messages.countMessages(source.id)).toBe(0)
        } finally { store.close() }
    })

    it('joins opens across the CAS and retries ordinary startup only once after a verified worker exit', async () => {
        const { store, engine, source, rpc, check, ready } = fixture()
        try {
            const calls: CodexDesktopRequest[] = []
            const concurrent: Promise<void>[] = []
            rpc.codexDesktop = async (_, request) => {
                calls.push(request)
                if (request.action === 'verify-history') return proof(request)
                if (request.action !== 'open') throw new Error('Unexpected operation')
                if (request.attemptId) {
                    concurrent.push(check(), engine.watchCodexDesktop(source.id, namespace))
                    await expect(engine.watchCodexDesktop(source.id, 'other', true)).rejects.toThrow()
                    return { ok: false, code: 'desktop_startup_transient', retryable: true, exited: true, attemptId: request.attemptId }
                }
                expect((await engine.resumeSession(source.id, namespace)).type).toBe('error')
                await expect(engine.sendMessage(source.id, { text: 'blocked' })).rejects.toThrow()
                ready()
                return true
            }
            await check()
            await Promise.all(concurrent)
            expect(calls.map(call => call.action)).toEqual(['verify-history', 'open', 'open'])
            expect(calls[2]).toEqual({ action: 'open', sessionId: source.id, home, threadId: source.metadata!.codexSessionId! })
            expect(store.messages.countMessages(source.id)).toBe(0)
            expect(store.sessions.getSession(source.id)?.metadataVersion).toBe(source.metadataVersion + 1)
        } finally { store.close() }
    })

    it.each(['timeout', 'alive', 'no exit', 'bad attempt', 'extra field', 'binding changed', 'refrozen', 'approval', 'queued input', 'offline', 'repeated'] as const)(
        'does not repeat activation or bypass protection after %s', async reason => {
            const { store, engine, rpc, source, check, ready } = fixture()
            try {
                let opens = 0
                rpc.codexDesktop = async (_, request) => {
                    if (request.action !== 'open') return proof(request)
                    opens++
                    if (reason === 'timeout') throw new Error('RPC timeout')
                    if (reason === 'alive') ready()
                    if (reason === 'offline') engine.getMachine(machineId)!.active = false
                    if (reason === 'queued input') store.messages.addMessage(source.id, { role: 'user', content: 'pending' }, 'queued')
                    if (reason === 'approval') {
                        store.sessions.updateSessionAgentState(source.id, { requests: { cmd: { tool: 'Bash', arguments: {} } } },
                            source.agentStateVersion, namespace)
                        engine.handleRealtimeEvent({ type: 'session-updated', sessionId: source.id })
                    }
                    if (reason === 'binding changed' || reason === 'refrozen') {
                        const row = store.sessions.getSession(source.id)!
                        const change = reason === 'refrozen' ? { conversationHistoryDiverged: true } : { path: '/other' }
                        store.sessions.updateSessionMetadata(source.id, { ...source.metadata, conversationHistoryDiverged: false, ...change },
                            row.metadataVersion, namespace)
                        engine.handleRealtimeEvent({ type: 'session-updated', sessionId: source.id })
                    }
                    return { ok: false, code: 'desktop_startup_transient', retryable: true, exited: reason !== 'no exit',
                        attemptId: reason === 'bad attempt' ? randomUUID() : request.attemptId, ...(reason === 'extra field' ? { force: true } : {}) }
                }
                await expect(check()).rejects.toMatchObject({ code: reason === 'refrozen' ? 'desktop_control_unavailable' : 'operation_unconfirmed' })
                expect(opens).toBe(reason === 'repeated' ? 2 : 1)
                if (reason === 'refrozen') expect(engine.getSession(source.id)?.metadata?.conversationHistoryDiverged).toBe(true)
            } finally { store.close() }
        })

    it('coalesces normal inactive opens without running verification', async () => {
        const { store, engine, rpc, create } = fixture()
        try {
            const ordinary = create({ conversationHistoryDiverged: undefined })
            let opens = 0
            rpc.codexDesktop = async (_, request) => {
                expect(request.action).toBe('open')
                opens++
                engine.handleSessionAlive({ sid: ordinary.id, time: Date.now() })
                engine.handleSessionReady({ sid: ordinary.id, time: Date.now() })
                return true
            }
            await Promise.all([1, 2, 3].map(() => engine.watchCodexDesktop(ordinary.id, namespace)))
            expect(opens).toBe(1)
        } finally { store.close() }
    })

    it('requires a strict correlated proof and never accepts ordinary Runner acknowledgements', async () => {
        const { store, engine, rpc, source, check } = fixture()
        try {
            const before = store.sessions.getSession(source.id)
            for (const wrong of [true, false, null, { verified: false }, { other: true }, { sessionId: randomUUID() },
                { threadId: randomUUID() }, { home: 'b'.repeat(64) }, { attemptId: randomUUID() }, { metadataVersion: 900 }]) {
                let attempts = 0
                rpc.codexDesktop = async (_, request) => {
                    attempts++
                    return wrong && typeof wrong === 'object' ? { ...proof(request), ...wrong } : wrong
                }
                await expect(check()).rejects.toThrow()
                expect(attempts).toBe(1)
                expect(store.sessions.getSession(source.id)).toEqual(before)
            }
            rpc.codexDesktop = async () => { throw new Error('Unsupported desktop request') }
            await expect(check()).rejects.toThrow()
            expect(engine.getSession(source.id)?.metadata?.conversationHistoryDiverged).toBe(true)
        } finally { store.close() }
    })

    it('does not initiate verification for normal opens, ineligible rows, or prior rollback notices', async () => {
        const { store, engine, rpc, create, source, check, ready } = fixture()
        try {
            let calls = 0
            rpc.codexDesktop = async () => { calls++; return true }
            await expect(engine.watchCodexDesktop(source.id, namespace)).rejects.toThrow()
            await expect(engine.watchCodexDesktop(source.id, 'other', true)).rejects.toThrow()
            expect((await engine.resumeSession(source.id, namespace)).type).toBe('error')
            for (const metadata of [
                { codexDesktopHistoryBlocked: true }, { conversationHistoryDiverged: false }, { lifecycleState: 'archived' },
                { codexDesktop: { ...desktop, projectIndex: true } }, { codexDesktop: { ...desktop, missing: true } },
                { codexRuntime: { kind: 'attached', state: 'history-changed', bindingId: randomUUID() } },
                { flavor: 'claude' }, { capabilities: { conversationHistory: { rewindToMessage: true } } },
                { codexResumePending: { machineId, nativeSessionId: randomUUID() } }, { codexSessionId: 'invalid' }
            ] satisfies Partial<Metadata>[]) {
                const row = create(metadata)
                await expect(engine.watchCodexDesktop(row.id, namespace, true)).rejects.toThrow()
            }
            store.messages.addMessage(source.id, { role: 'agent', content: {
                type: 'event', data: { type: 'message', message: rollback }, padding: 'x'.repeat(300)
            } })
            await expect(check()).rejects.toThrow()
            ready()
            await expect(check()).rejects.toThrow()
            expect(calls).toBe(0)
        } finally { store.close() }
    })

    it.each(['activation', 'metadata', 'agent state', 'transcript', 'machine'] as const)('discards proof after a concurrent %s change', async change => {
        const { store, engine, rpc, source, check, ready } = fixture()
        try {
            let calls = 0
            rpc.codexDesktop = async (_, request) => {
                calls++
                if (change === 'activation') ready()
                if (change === 'metadata') store.sessions.updateSessionMetadata(source.id,
                    { ...source.metadata, path: '/other' }, source.metadataVersion, namespace)
                if (change === 'agent state') store.sessions.updateSessionAgentState(source.id,
                    { controlledByUser: false, requests: {}, completedRequests: {} }, source.agentStateVersion, namespace)
                if (change === 'transcript') store.messages.addMessage(source.id, { role: 'user', content: 'new' })
                if (change === 'machine') engine.getMachine(machineId)!.active = false
                return proof(request)
            }
            await expect(check()).rejects.toThrow()
            expect(calls).toBe(1)
            expect(store.sessions.getSession(source.id)?.metadata).toMatchObject({ conversationHistoryDiverged: true })
        } finally { store.close() }
    })

    it('waits for current readiness before reporting success and lets a verified row retry normal open', async () => {
        const { store, engine, rpc, source, check, ready } = fixture()
        try {
            let calls = 0
            rpc.codexDesktop = async (_, request) => {
                if (request.action !== 'open') return proof(request)
                if (++calls === 1) engine.handleSessionAlive({ sid: source.id, time: Date.now() })
                else { expect(request.attemptId).toBeUndefined(); ready() }
                return true
            }
            const wait = engine.waitForSessionReady.bind(engine)
            engine.waitForSessionReady = id => wait(id, 0)
            await expect(check()).rejects.toThrow('did not become ready')
            engine.handleSessionEnd({ sid: source.id, time: Date.now() })
            engine.waitForSessionReady = wait
            await engine.watchCodexDesktop(source.id, namespace)
            expect(calls).toBe(2)
        } finally { store.close() }
    })
})

describe('CLI desktop replay ids', () => {
    it('returns consumed ids only to the original account and bound machine, without reading queued messages', async () => {
        const { store, engine, create, source } = fixture()
        try {
            const app = new Hono()
            const mfa = {
                runner: (token: string) => ({ namespace: token === 'hr_other' ? 'other' : namespace, machineId: token === 'hr_wrong' ? 'pc' : machineId })
            }
            app.route('/cli', createCliRoutes(() => engine, () => ({
                cliApiToken: 'token', dataDir: '/unused', githubPrAwareness: false, sources: { githubPrAwareness: 'file' }
            }), undefined, mfa as never))
            store.messages.addMessage(source.id, { role: 'agent' }, 'done')
            store.messages.markMessagesInvoked(source.id, ['done'], Date.now())
            store.messages.addMessage(source.id, { role: 'user' }, 'queued')
            store.messages.addMessage(source.id, { role: 'user' }, 'later', Date.now() + 60_000)
            store.messages.addMessage(source.id, { role: 'agent' })
            const request = (token: string, id = source.id) => app.request('/cli/sessions/' + id + '/desktop-replay-ids',
                { headers: { authorization: 'Bearer ' + token } })
            expect((await request('invalid')).status).toBe(401)
            expect((await request('hr_other')).status).toBe(403)
            expect((await request('hr_wrong')).status).toBe(403)
            expect((await request('hr_mac', randomUUID())).status).toBe(404)
            expect((await request('hr_mac', create({ codexDesktop: { ...desktop, projectIndex: true } }).id)).status).toBe(409)
            expect((await request('hr_mac', create({ codexRuntime: { kind: 'attached', bindingId: randomUUID(), state: 'attached' } }).id)).status).toBe(409)
            const result = await request('hr_mac')
            expect(result.status).toBe(200)
            expect(await result.json()).toEqual({ ids: ['done'] })
            expect(store.messages.getUninvokedLocalMessages(source.id).map(row => row.localId)).toEqual(['queued', 'later'])
        } finally { store.close() }
    })
})
