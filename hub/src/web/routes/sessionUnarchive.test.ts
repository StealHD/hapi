import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { FOLLOW_SESSION_REDIRECTS_HEADER } from '@hapi/protocol'
import { Hono } from 'hono'
import { RpcRegistry } from '../../socket/rpcRegistry'
import { Store } from '../../store'
import type { RpcGateway } from '../../sync/rpcGateway'
import { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createSessionsRoutes } from './sessions'

describe('POST /sessions/:id/unarchive', () => {
    const namespace = 'member'
    let store: Store
    let engine: SyncEngine
    let rpc: RpcGateway

    beforeEach(() => {
        store = new Store(':memory:')
        const io = { of: () => ({ adapter: { rooms: new Map() }, to: () => ({ emit() {} }) }) }
        engine = new SyncEngine(store, io as never, new RpcRegistry(), { broadcast() {} } as never)
        engine.stop()
        rpc = (engine as unknown as { rpcGateway: RpcGateway }).rpcGateway
    })
    afterEach(() => store.close())

    function create(fields: Record<string, unknown> = {}) {
        return engine.getOrCreateSession(randomUUID(), {
            path: '/work', host: 'test', flavor: 'claude', lifecycleState: 'archived', lifecycleStateSince: 1,
            archivedBy: 'hub', archiveReason: 'Archived by user', ...fields
        }, null, namespace)
    }

    function unarchive(id: string, asNamespace = namespace) {
        const app = new Hono<WebAppEnv>()
        app.use('*', async (c, next) => {
            c.set('namespace', asNamespace)
            await next()
        })
        app.route('/api', createSessionsRoutes(() => engine))
        return app.request('/api/sessions/' + id + '/unarchive', {
            method: 'POST', headers: { [FOLLOW_SESSION_REDIRECTS_HEADER]: '1' }
        })
    }

    it('restores a desktop row in place while the Mac is offline and keeps its history protections', async () => {
        const session = create({
            flavor: 'codex', machineId: 'mac', codexSessionId: randomUUID(),
            codexDesktop: { home: 'a'.repeat(64), createdAt: 1, updatedAt: 2 },
            codexDesktopHistoryBlocked: true, conversationHistoryDiverged: true,
            codexDesktopPermissionConfirmation: 'read-only', preferredPermissionMode: 'read-only',
            unknownRunnerField: { retained: true }
        })
        store.messages.addMessage(session.id, { role: 'user', content: { type: 'text', text: 'existing' } })
        const messages = store.messages.getMessages(session.id)
        const before = store.sessions.getSession(session.id)!
        const events: string[] = []
        engine.subscribe(event => {
            if (event.type === 'session-updated' && event.sessionId === session.id) events.push(event.type)
        })
        const res = await unarchive(session.id)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true })
        const after = store.sessions.getSession(session.id)!
        const expected = { ...(before.metadata as Record<string, unknown>) }
        delete expected.lifecycleState
        delete expected.archivedBy
        delete expected.archiveReason
        expect(after.metadata).toEqual({ ...expected, lifecycleStateSince: expect.any(Number) })
        expect(after.metadataVersion).toBe(before.metadataVersion + 1)
        expect(after.updatedAt).toBe(before.updatedAt)
        expect(after.active).toBeFalse()
        expect(engine.getSession(session.id)?.metadata?.lifecycleState).toBeUndefined()
        expect(store.messages.getMessages(session.id)).toEqual(messages)
        expect(events).toEqual(['session-updated'])
        await expect(engine.watchCodexDesktop(session.id, namespace)).rejects.toThrow()
        expect((await unarchive(session.id)).status).toBe(409)
    })

    it('restores a CLI archive without spawning or migrating a legacy Cursor session', async () => {
        const session = create({ flavor: 'cursor', cursorSessionId: 'native', archivedBy: 'cli' })
        expect((await unarchive(session.id)).status).toBe(200)
        const after = engine.getSession(session.id)!
        expect(after.active).toBeFalse()
        expect(after.metadata?.cursorSessionId).toBe('native')
        expect(after.metadata?.cursorSessionProtocol).toBeUndefined()
        expect(after.metadata?.lifecycleState).toBeUndefined()
    })

    it('refuses other namespaces and merged-away IDs even with redirect opt-in', async () => {
        const session = create()
        store.sessionRedirects.record('old', session.id, namespace)
        expect((await unarchive(session.id, 'default')).status).toBe(403)
        expect((await unarchive('missing')).status).toBe(404)
        expect((await unarchive('old')).status).toBe(409)
        expect(engine.unarchiveSession(session.id, 'other')).toBeFalse()
        expect(store.sessions.getSession(session.id)?.metadataVersion).toBe(session.metadataVersion)
    })

    it('rejects ordinary offline, active and pending-fork rows', async () => {
        const live = create({ archivedBy: 'cli' })
        engine.handleSessionAlive({ sid: live.id, time: Date.now() })
        expect(engine.getSession(live.id)?.active).toBeTrue()
        const offline = create({ lifecycleState: 'running' })
        const pending = create({ flavor: 'codex', codexArchivedFork: { operationId: randomUUID(), childSessionId: randomUUID() } })
        for (const row of [live, offline, pending]) {
            const before = store.sessions.getSession(row.id)
            expect((await unarchive(row.id)).status).toBe(409)
            expect(store.sessions.getSession(row.id)).toEqual(before)
        }
    })

    it('leaves an archive in progress alone until the original request settles', async () => {
        const row = create()
        let finish!: () => void
        rpc.killSession = () => new Promise(resolve => { finish = () => resolve({}) })
        const archive = engine.archiveSession(row.id)
        try {
            expect((await unarchive(row.id)).status).toBe(409)
            expect(engine.getSession(row.id)?.metadata?.lifecycleState).toBe('archived')
        } finally {
            finish()
            await archive
        }
        expect((await unarchive(row.id)).status).toBe(200)
    })

    it('does not overwrite a newer archive or clear an active row behind a stale cache', async () => {
        const row = create()
        const changed = store.sessions.updateSessionMetadata(row.id, {
            ...row.metadata, lifecycleStateSince: 10, name: 'new archive'
        }, row.metadataVersion, namespace)
        expect(changed.result).toBe('success')
        const before = store.sessions.getSession(row.id)
        expect((await unarchive(row.id)).status).toBe(409)
        expect(store.sessions.getSession(row.id)).toEqual(before)
        expect(engine.getSession(row.id)?.metadata?.name).toBe('new archive')
        store.sessions.setSessionActive(row.id, true, Date.now(), namespace)
        expect((await unarchive(row.id)).status).toBe(409)
        expect(store.sessions.getSession(row.id)?.metadata).toEqual(before?.metadata)
    })
})
