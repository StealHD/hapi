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
    session?: Session
    answerDesktopQuestion?: SyncEngine['answerDesktopQuestion']
    approvePermission?: SyncEngine['approvePermission']
    denyPermission?: SyncEngine['denyPermission']
    checkPermissionControl?: SyncEngine['checkPermissionControl']
}) {
    const session = opts?.session ?? createSession()
    const engine = {
        answerDesktopQuestion: opts?.answerDesktopQuestion,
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

describe('desktop question answers', () => {
    const questionId = JSON.stringify(['request_user_input_async', 'call-1', 0])
    const id = 'codex-async-question:' + JSON.stringify(['thread', questionId])
    const path = '/api/sessions/session-1/permissions/' + encodeURIComponent(id) + '/answer'
    const answers = { [questionId]: { answers: ['A', 'user_note: details'] } }

    function fixture() {
        const session = createSession()
        session.metadata = {
            path: '/project', host: 'Mac', flavor: 'codex', codexSessionId: 'thread',
            codexDesktop: { home: 'a'.repeat(64), createdAt: 1, updatedAt: 2, mode: 'queue' }
        }
        session.agentState!.requests = { [id]: {
            tool: 'request_user_input', toolCallId: id, desktopAnswer: 'ready',
            arguments: { isBlocking: false, questions: [{ id: questionId, question: 'Which option?', options: [{ label: 'A' }] }] }
        } }
        const calls: unknown[] = []
        const app = createApp({
            session,
            answerDesktopQuestion: async (...args) => {
                calls.push(args)
                return { ok: true, status: 'queued' }
            }
        })
        const send = (body: unknown = { answers }) => app.request(path, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
        })
        return { session, pending: session.agentState!.requests[id], send, calls, app }
    }

    it.each(['answer', 'approve', 'deny', 'check-control'])('rejects expired %s before any Runner RPC, even with a stale pending copy', async action => {
        const { session, pending, app, calls } = fixture()
        session.agentState!.completedRequests = { [id]: { ...pending, status: 'canceled', reason: 'expired' } }
        for (const stale of [true, false]) {
            if (!stale) delete session.agentState!.requests![id]
            const response = await app.request(path.replace(/answer$/, action), {
                method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answers })
            })
            expect(response.status).toBe(409)
            expect(await response.json()).toMatchObject({ code: 'permission_request_inactive' })
        }
        expect(calls).toHaveLength(0)
    })

    it('passes the exact question and answers to the Runner without settling pending state', async () => {
        const { send, calls, pending, session } = fixture()
        for (const state of ['ready', 'sending', 'queued', 'unconfirmed'] as const) {
            pending.desktopAnswer = state
            const response = await send()
            expect(response.status).toBe(200)
            expect(await response.json()).toEqual({ ok: true, status: 'queued' })
            expect(calls.at(-1)).toEqual(['session-1', { id, answers }])
            expect(session.agentState?.requests?.[id]).toBe(pending)
        }
    })

    function batchFixture() {
        const f = fixture()
        const secondId = JSON.stringify(['request_user_input_async', 'call-1', 1])
        const key = 'codex-async-question:' + JSON.stringify(['thread', secondId])
        f.pending.desktopQuestionTurnId = 'turn'
        const second = f.session.agentState!.requests![key] = {
            ...f.pending, toolCallId: key,
            arguments: { isBlocking: false, questions: [{ id: secondId, question: 'Where?' }] }
        }
        const body = { turnId: 'turn', answers: { ...answers, [secondId]: { answers: ['user_note: Local'] } } }
        return { ...f, key, second, body }
    }

    it('forwards the entire same-turn batch once', async () => {
        const { body, send, calls } = batchFixture()
        expect((await send(body)).status).toBe(200)
        expect(calls).toEqual([['session-1', { id, ...body }]])
    })

    it('rejects an empty Other or unknown option in any member before calling the Runner', async () => {
        const { body, send, calls } = batchFixture()
        for (const values of [['None of the above'], ['disallowed'], ['user_note:    ']]) {
            body.answers[questionId] = { answers: values }
            expect((await send(body)).status).toBe(400)
        }
        expect(calls).toHaveLength(0)
    })

    it.each(['expired', 'withdrawn', 'missing', 'stale-turn', 'unsupported', 'queued', 'child', 'blocking'])(
        'rejects the entire batch before any RPC when the second question is %s', async reason => {
            const { body, send, calls, session, key, second } = batchFixture()
            if (reason === 'expired') session.agentState!.completedRequests = { [key]: { ...second, status: 'canceled', reason: 'expired' } }
            if (reason === 'withdrawn') session.agentState!.completedRequests = { [key]: { ...second, status: 'canceled', decision: 'denied' } }
            if (reason === 'missing') delete session.agentState!.requests![key]
            if (reason === 'stale-turn') second.desktopQuestionTurnId = 'other'
            if (reason === 'queued') second.desktopAnswer = 'queued'
            if (reason === 'unsupported') second.desktopQuestionTurnId = undefined
            if (reason === 'child') second.toolCallId = 'codex-async-question:' + JSON.stringify(['child', 'item'])
            if (reason === 'blocking') second.arguments.isBlocking = true
            expect((await send(body)).status).toBe(409)
            expect(calls).toHaveLength(0)
        }
    )

    it('rejects foreign fields, flat input, empty answers, extra keys and another question', async () => {
        const { send, calls } = fixture()
        for (const body of [
            {}, { id, answers }, { answers, mode: 'yolo' }, { answers, approved: true },
            { answers: { [questionId]: ['A'] } }, { answers: { other: { answers: ['B'] } } },
            { answers: { ...answers, other: { answers: ['B'] } } },
            { answers: { [questionId]: { answers: [] } } }, { answers: { [questionId]: { answers: ['  '] } } },
            { answers: { [questionId]: { answers: ['A'], threadId: 'other' } } }
        ]) expect((await send(body)).status).toBe(400)
        expect(calls).toHaveLength(0)
    })

    it('never turns a stale, unsupported, blocking or child request into a root answer', async () => {
        const checks: Array<(context: ReturnType<typeof fixture>) => void> = [
            ({ session }) => { session.active = false },
            ({ session }) => { session.metadata!.codexDesktop = undefined },
            ({ session }) => { session.metadata!.flavor = 'claude' },
            ({ session }) => { session.metadata!.codexSessionId = 'other-root' },
            ({ session }) => { session.metadata!.conversationHistoryDiverged = true },
            ({ pending }) => { pending.desktopAnswer = undefined },
            ({ pending }) => { pending.tool = 'Bash' },
            ({ pending }) => { pending.arguments = { isBlocking: true, questions: [{ id: questionId, question: 'Q' }] } }
        ]
        for (const change of checks) {
            const current = fixture()
            change(current)
            expect((await current.send()).status).toBe(409)
            expect(current.calls).toHaveLength(0)
        }
        const { session, send, calls } = fixture()
        delete session.agentState!.requests![id]
        expect((await send()).status).toBe(404)
        expect(calls).toHaveLength(0)
    })
})
