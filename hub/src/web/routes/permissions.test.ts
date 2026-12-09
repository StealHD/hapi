import { describe, expect, it } from 'bun:test'
import { Hono } from 'hono'
import { SessionControlError } from '@hapi/protocol/rpcMethods'
import type { Session, SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { PermissionRequestNotFoundError, PermissionResponseRejectedError } from '../../sync/rpcGateway'
import { createPermissionsRoutes } from './permissions'

function createSession(): Session {
    return {
        id: 'session-1',
        namespace: 'default',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata: { path: '/tmp/project', host: 'localhost', flavor: 'claude' },
        metadataVersion: 1,
        agentState: {
            controlledByUser: false,
            requests: {
                'request-1': { tool: 'AskUserQuestion', arguments: {}, createdAt: 1 }
            },
            completedRequests: {}
        },
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 1,
        model: null,
        modelReasoningEffort: null,
        effort: null,
        serviceTier: null,
        permissionMode: 'default',
        collaborationMode: 'default'
    } as Session
}

function createApp(opts?: {
    approvePermission?: SyncEngine['approvePermission']
    denyPermission?: SyncEngine['denyPermission']
    checkPermissionControl?: SyncEngine['checkPermissionControl']
}) {
    const session = createSession()
    const engine = {
        resolveSessionAccess: () => ({ ok: true, sessionId: session.id, session }),
        approvePermission: opts?.approvePermission ?? (async () => {}),
        denyPermission: opts?.denyPermission ?? (async () => {}),
        checkPermissionControl: opts?.checkPermissionControl
    } as Partial<SyncEngine>

    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', 'default')
        await next()
    })
    app.route('/api', createPermissionsRoutes(() => engine as SyncEngine))
    return app
}

// tiann/hapi#1735: a stale/canceled permission request must not silently
// accept an answer — the operator needs to see it failed.
describe('permissions routes (tiann/hapi#1735)', () => {
    it.each(['approve', 'deny'])('returns a retryable error detail for a rejected %s reply', async action => {
        const reason = 'The selected response is not offered by this request'
        let rejected = true
        const reply = async () => {
            if (rejected) throw new PermissionResponseRejectedError(reason)
        }
        const app = createApp({ approvePermission: reply, denyPermission: reply })
        const send = () => app.request('/api/sessions/session-1/permissions/request-1/' + action, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({})
        })
        const failure = await send()
        expect(failure.status).toBe(502)
        expect(await failure.json()).toEqual({ error: reason })
        rejected = false
        expect((await send()).status).toBe(200)
    })

    it('checks the exact pending request without sending a decision', async () => {
        const calls: string[][] = []
        const app = createApp({
            checkPermissionControl: async (...args) => { calls.push(args) },
            approvePermission: async () => { throw new Error('Unexpected approval') },
            denyPermission: async () => { throw new Error('Unexpected denial') }
        })
        const path = '/api/sessions/session-1/permissions/'
        const response = await app.request(path + 'request-1/check-control', { method: 'POST' })
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ ok: true })
        const missing = await app.request(path + 'constructor/check-control', { method: 'POST' })
        expect(missing.status).toBe(404)
        expect(await missing.json()).toMatchObject({ code: 'permission_request_inactive' })
        expect(calls).toEqual([['session-1', 'request-1']])
    })

    it.each([
        ['check-control', 'desktop_control_unavailable', 409],
        ['approve', 'permission_thread_unavailable', 409],
        ['deny', 'operation_unconfirmed', 503],
    ] as const)('preserves the control error for %s', async (action, code, status) => {
        const reject = async () => { throw new SessionControlError(code, 'Runner control failed') }
        const app = createApp({ approvePermission: reject, denyPermission: reject, checkPermissionControl: reject })
        const path = '/api/sessions/session-1/permissions/request-1/' + action
        const response = await app.request(path, { method: 'POST' })
        expect(response.status).toBe(status)
        expect(await response.json()).toEqual({ error: 'Runner control failed', code })
    })

    it('approves a pending request', async () => {
        const app = createApp()
        const res = await app.request('/api/sessions/session-1/permissions/request-1/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ answers: { '0': ['Alpha'] } })
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ ok: true })
    })

    it('returns 409 when the CLI no longer has the request pending on approve', async () => {
        const app = createApp({
            approvePermission: async () => { throw new PermissionRequestNotFoundError('request-1') }
        })
        const res = await app.request('/api/sessions/session-1/permissions/request-1/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ answers: { '0': ['Alpha'] } })
        })
        expect(res.status).toBe(409)
        expect(await res.json()).toEqual({
            error: 'Permission request is no longer active: request-1',
            code: 'permission_request_inactive'
        })
    })

    it('returns 409 when the CLI no longer has the request pending on deny', async () => {
        const app = createApp({
            denyPermission: async () => { throw new PermissionRequestNotFoundError('request-1') }
        })
        const res = await app.request('/api/sessions/session-1/permissions/request-1/deny', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        expect(res.status).toBe(409)
        expect(await res.json()).toEqual({
            error: 'Permission request is no longer active: request-1',
            code: 'permission_request_inactive'
        })
    })

    it('404s for a request id the session has never heard of, without calling the engine', async () => {
        let called = false
        const app = createApp({ approvePermission: async () => { called = true } })
        const res = await app.request('/api/sessions/session-1/permissions/unknown-request/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        expect(res.status).toBe(404)
        expect(called).toBe(false)
    })

    it('lets an unrelated engine error propagate instead of being swallowed as a 409', async () => {
        const app = createApp({
            approvePermission: async () => { throw new Error('boom') }
        })
        const res = await app.request('/api/sessions/session-1/permissions/request-1/approve', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({})
        })
        // Hono's default error handling turns an unhandled throw into a 500,
        // not a 409 — the route only special-cases PermissionRequestNotFoundError.
        expect(res.status).toBe(500)
    })
})
