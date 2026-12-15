/**
 * Tests for the POST /sessions/:id/messages route.
 *
 * Covers:
 * - #2  server-side scheduledAt upper bound (7-day cap)
 * - #4  Zod error details exposed in response body (issues field)
 */
import { describe, expect, it } from 'bun:test'
import { SessionControlError } from '@hapi/protocol/rpcMethods'
import { Hono } from 'hono'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { createMessagesRoutes } from './messages'

type GetMessagesPage = SyncEngine['getMessagesPage']
type GetMessageContext = SyncEngine['getMessageContext']

// TS note: engine is cast to unknown→SyncEngine so test helpers don't need to
// satisfy the full SyncEngine shape (only the subset the route under test uses).

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createApp(opts: {
    active?: boolean
    getSessionOutline?: SyncEngine['getSessionOutline']
    resolveSessionAccess?: SyncEngine['resolveSessionAccess']
    sendMessage?: (sessionId: string, payload: unknown) => Promise<void>
    getMessagesPage?: GetMessagesPage
    getMessageContext?: GetMessageContext
    getQueuedState?: (sessionId: string, localIds: string[]) => {
        queuedLocalIds: string[]
        indeterminateLocalIds: string[]
        invokedLocalMessages: Array<{ localId: string; invokedAt: number }>
    }
    steerQueuedMessage?: (sessionId: string, messageId: string) => Promise<unknown>
}) {
    const sentMessages: Array<{ sessionId: string; payload: unknown }> = []
    const queuedStateCalls: Array<{ sessionId: string; localIds: string[] }> = []
    const sendMessage = opts.sendMessage ?? (async (sessionId: string, payload: unknown) => {
        sentMessages.push({ sessionId, payload })
    })
    const getQueuedState = opts.getQueuedState ?? ((sessionId: string, localIds: string[]) => {
        queuedStateCalls.push({ sessionId, localIds })
        return {
            queuedLocalIds: localIds.filter((localId) => localId.startsWith('queued-')),
            indeterminateLocalIds: [],
            invokedLocalMessages: localIds
                .filter((localId) => localId.startsWith('invoked-'))
                .map((localId) => ({ localId, invokedAt: 1_000 }))
        }
    })
    const getMessagesPage = opts.getMessagesPage ?? (() => ({
        messages: [],
        page: {
            direction: 'latest',
            limit: 50,
            epoch: 0,
            reset: false,
            nextBeforeSeq: null,
            nextBeforeAt: null,
            nextAfterSeq: null,
            nextAfterAt: null,
            snapshotHeadSeq: null,
            snapshotHeadAt: null,
            hasMore: false
        }
    }))
    const getMessageContext = opts.getMessageContext ?? (() => null)

    const engine = {
        getSessionOutline: opts.getSessionOutline,
        resolveSessionAccess: opts.resolveSessionAccess ?? (() => ({
            ok: true,
            sessionId: 'session-1',
            session: { id: 'session-1', active: opts.active !== false }
        })),
        sendMessage,
        getQueuedState,
        cancelQueuedMessage: async () => ({ status: 'cancelled' }),
        steerQueuedMessage: opts.steerQueuedMessage ?? (async () => ({ status: 'failed', error: 'Steer failed', localId: null })),
        getMessagesPage,
        getMessageContext,
    } as unknown as SyncEngine

    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.set('namespace', 'default')
        await next()
    })
    app.route('/api', createMessagesRoutes(() => engine as SyncEngine))

    return { app, sentMessages, queuedStateCalls }
}

describe('GET /api/sessions/:id/outline', () => {
    it('checks the caller namespace before any lookups or query handling', async () => {
        for (const reason of ['access-denied', 'not-found'] as const) {
            let read = false
            const { app } = createApp({
                resolveSessionAccess: (session, namespace) => {
                    expect([session, namespace]).toEqual(['private', 'default'])
                    return { ok: false, reason }
                },
                getSessionOutline: () => { read = true; throw new Error('unexpected read') }
            })
            const response = await app.request('/api/sessions/private/outline?limit=1000')
            expect(response.status).toBe(reason === 'access-denied' ? 403 : 404)
            expect(read).toBe(false)
        }
    })

    it('uses the authorized session, even when inactive, and validates composite cursors', async () => {
        const calls: unknown[] = []
        const { app } = createApp({
            active: false,
            getSessionOutline: (id, query) => {
                calls.push([id, query])
                return { items: [], page: { epoch: 0, reset: false, hasMore: false, nextBeforeAt: null, nextBeforeSeq: null } }
            }
        })
        const route = '/api/sessions/requested-id/outline'
        expect((await app.request(route)).status).toBe(200)
        expect((await app.request(route + '?limit=3&q=foo&beforeAt=0&beforeSeq=1&epoch=0')).status).toBe(200)
        for (const query of ['limit=0', 'limit=201', 'beforeAt=1', 'beforeAt=4&beforeSeq=2', 'epoch=2', 'q=' + 'x'.repeat(513)]) {
            expect((await app.request(route + '?' + query)).status).toBe(400)
        }
        expect(calls).toEqual([
            ['session-1', { limit: 60 }],
            ['session-1', { limit: 3, q: 'foo', beforeAt: 0, beforeSeq: 1, epoch: 0 }]
        ])
    })
})

describe('GET /api/sessions/:id/messages', () => {
    it('uses latest mode by default and returns the full page metadata', async () => {
        const calls: Array<{ sessionId: string; options: Parameters<GetMessagesPage>[1] }> = []
        const { app } = createApp({
            getMessagesPage: (sessionId, options) => {
                calls.push({ sessionId, options })
                return {
                    messages: [],
                    page: {
                        direction: 'latest',
                        limit: options.limit,
                        epoch: 4,
                        reset: false,
                        nextBeforeSeq: 10,
                        nextBeforeAt: 1_000,
                        nextAfterSeq: null,
                        nextAfterAt: null,
                        snapshotHeadSeq: 20,
                        snapshotHeadAt: 2_000,
                        hasMore: true
                    }
                }
            }
        })

        const response = await app.request('/api/sessions/session-1/messages')

        expect(response.status).toBe(200)
        expect(calls).toEqual([{
            sessionId: 'session-1',
            options: { limit: 50, before: null, after: null, until: null, epoch: null }
        }])
        expect(await response.json()).toEqual({
            messages: [],
            page: {
                direction: 'latest',
                limit: 50,
                epoch: 4,
                reset: false,
                nextBeforeSeq: 10,
                nextBeforeAt: 1_000,
                nextAfterSeq: null,
                nextAfterAt: null,
                snapshotHeadSeq: 20,
                snapshotHeadAt: 2_000,
                hasMore: true
            }
        })
    })

    it('forwards after, snapshot-head, epoch, and limit query parameters', async () => {
        const calls: Array<{ sessionId: string; options: Parameters<GetMessagesPage>[1] }> = []
        const { app } = createApp({
            getMessagesPage: (sessionId, options) => {
                calls.push({ sessionId, options })
                return {
                    messages: [],
                    page: {
                        direction: 'after',
                        limit: options.limit,
                        epoch: options.epoch ?? 0,
                        reset: false,
                        nextBeforeSeq: null,
                        nextBeforeAt: null,
                        nextAfterSeq: 11,
                        nextAfterAt: 1_100,
                        snapshotHeadSeq: 20,
                        snapshotHeadAt: 2_000,
                        hasMore: true
                    }
                }
            }
        })

        const response = await app.request(
            '/api/sessions/session-1/messages?afterAt=1000&afterSeq=10&untilAt=2000&untilSeq=20&epoch=3&limit=25'
        )

        expect(response.status).toBe(200)
        expect(calls).toEqual([{
            sessionId: 'session-1',
            options: {
                limit: 25,
                before: null,
                after: { at: 1_000, seq: 10 },
                until: { at: 2_000, seq: 20 },
                epoch: 3
            }
        }])
    })

    it('rejects mixed directional cursors before calling the engine', async () => {
        let called = false
        const { app } = createApp({
            getMessagesPage: () => {
                called = true
                throw new Error('must not be called')
            }
        })

        const response = await app.request(
            '/api/sessions/session-1/messages?beforeAt=1000&beforeSeq=10&afterAt=2000&afterSeq=20'
        )

        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ error: 'Invalid query' })
        expect(called).toBe(false)
    })
})

describe('GET /api/sessions/:id/messages/:messageId/context', () => {
    it('returns a bounded message context for an authorized session', async () => {
        const context = {
            messages: [],
            targetMessageId: 'message-target',
            page: {
                epoch: 3,
                nextBeforeSeq: 10,
                nextBeforeAt: 1_000,
                snapshotHeadSeq: 20,
                snapshotHeadAt: 2_000,
                hasMore: true
            }
        }
        const calls: Array<{ sessionId: string; messageId: string }> = []
        const { app } = createApp({
            getMessageContext: (sessionId, messageId) => {
                calls.push({ sessionId, messageId })
                return context
            }
        })

        const response = await app.request('/api/sessions/session-1/messages/message-target/context')

        expect(response.status).toBe(200)
        expect(calls).toEqual([{ sessionId: 'session-1', messageId: 'message-target' }])
        expect(await response.json()).toEqual(context)
    })

    it('returns null when the target message no longer exists', async () => {
        const { app } = createApp({ getMessageContext: () => null })

        const response = await app.request('/api/sessions/session-1/messages/missing/context')

        expect(response.status).toBe(200)
        expect(await response.json()).toBeNull()
    })
})

// ---------------------------------------------------------------------------
// #2 server-side scheduledAt upper bound
// ---------------------------------------------------------------------------

describe('POST /api/sessions/:id/messages — #2 scheduledAt upper bound', () => {
    it('rejects scheduledAt more than 7 days in the future with 400 and clear message', async () => {
        const { app } = createApp({})

        const eightDaysMs = Date.now() + 8 * 24 * 60 * 60 * 1000
        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hello', localId: 'local-1', scheduledAt: eightDaysMs })
        })

        expect(response.status).toBe(400)
        const body = await response.json() as { error: string; issues?: { _errors?: string[] } }
        expect(body.error).toBe('Invalid body')
        // #4: issues field must be present
        expect(body.issues).toBeDefined()
        // The 7-day message must appear somewhere in the issues
        const issuesStr = JSON.stringify(body.issues)
        expect(issuesStr).toContain('7 days')
    })

    it('accepts scheduledAt exactly at the 7-day boundary (inclusive)', async () => {
        const { app, sentMessages } = createApp({})

        // Use slightly less than 7 days to avoid flakiness at the exact boundary
        const nearlySevenDays = Date.now() + 7 * 24 * 60 * 60 * 1000 - 1000
        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hello', localId: 'local-2', scheduledAt: nearlySevenDays })
        })

        expect(response.status).toBe(200)
        expect(sentMessages).toHaveLength(1)
    })

    it('accepts null scheduledAt (immediate send)', async () => {
        const { app, sentMessages } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hello', localId: 'local-3', scheduledAt: null })
        })

        expect(response.status).toBe(200)
        expect(sentMessages).toHaveLength(1)
    })

    it('accepts missing scheduledAt (immediate send)', async () => {
        const { app, sentMessages } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hello' })
        })

        expect(response.status).toBe(200)
        expect(sentMessages).toHaveLength(1)
    })
})

describe('POST /api/sessions/:id/messages — deliveryMode', () => {
    it('forwards an immediate steer intent to the hub', async () => {
        const { app, sentMessages } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'steer now', localId: 'local-steer', deliveryMode: 'steer' })
        })

        expect(response.status).toBe(200)
        expect(sentMessages).toEqual([{
            sessionId: 'session-1',
            payload: {
                text: 'steer now',
                localId: 'local-steer',
                attachments: undefined,
                sentFrom: 'webapp',
                scheduledAt: undefined,
                deliveryMode: 'steer'
            }
        }])
    })

    it('rejects scheduled steer delivery before calling the hub', async () => {
        const { app, sentMessages } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                text: 'steer later',
                localId: 'local-scheduled-steer',
                scheduledAt: Date.now() + 60_000,
                deliveryMode: 'steer'
            })
        })

        expect(response.status).toBe(400)
        expect(JSON.stringify(await response.json())).toContain('deliveryMode')
        expect(sentMessages).toHaveLength(0)
    })
})

// ---------------------------------------------------------------------------
// #4 Zod error details in response body
// ---------------------------------------------------------------------------

describe('POST /api/sessions/:id/messages — #4 Zod error issues in response', () => {
    it('returns issues when scheduledAt is set but localId is missing', async () => {
        const { app } = createApp({})

        const futureMs = Date.now() + 60_000
        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hello', scheduledAt: futureMs })
        })

        expect(response.status).toBe(400)
        const body = await response.json() as { error: string; issues?: unknown }
        expect(body.error).toBe('Invalid body')
        expect(body.issues).toBeDefined()
        const issuesStr = JSON.stringify(body.issues)
        expect(issuesStr).toContain('localId')
    })

    it('returns issues with a non-string text field', async () => {
        const { app } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 123 })
        })

        expect(response.status).toBe(400)
        const body = await response.json() as { error: string; issues?: unknown }
        expect(body.error).toBe('Invalid body')
        expect(body.issues).toBeDefined()
    })
})

// ---------------------------------------------------------------------------
// HAPI Bot R3 finding 3: scheduledAt + attachments rejected
// ---------------------------------------------------------------------------

describe('POST /api/sessions/:id/messages — scheduledAt + attachments rejected', () => {
    it('rejects scheduledAt combined with non-empty attachments with 400', async () => {
        const { app, sentMessages } = createApp({})

        const futureMs = Date.now() + 60_000
        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                text: 'hello',
                localId: 'local-att',
                scheduledAt: futureMs,
                attachments: [{ id: 'att-1', filename: 'a.png', mimeType: 'image/png', size: 10, path: '/tmp/a.png' }]
            })
        })

        expect(response.status).toBe(400)
        const body = await response.json() as { error: string; issues?: unknown }
        expect(body.error).toBe('Invalid body')
        const issuesStr = JSON.stringify(body.issues)
        expect(issuesStr).toContain('attachments')
        expect(sentMessages).toHaveLength(0)
    })

    it('accepts scheduledAt with empty attachments array', async () => {
        const { app, sentMessages } = createApp({})

        const futureMs = Date.now() + 60_000
        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                text: 'hello',
                localId: 'local-att-2',
                scheduledAt: futureMs,
                attachments: []
            })
        })

        expect(response.status).toBe(200)
        expect(sentMessages).toHaveLength(1)
    })

    it('accepts immediate send with attachments (no scheduledAt)', async () => {
        const { app, sentMessages } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                text: 'hello',
                attachments: [{ id: 'att-2', filename: 'b.png', mimeType: 'image/png', size: 10, path: '/tmp/b.png' }]
            })
        })

        expect(response.status).toBe(200)
        expect(sentMessages).toHaveLength(1)
    })
})

// ---------------------------------------------------------------------------
// #918: inactive session 409 carries a machine-readable code
// ---------------------------------------------------------------------------

describe('POST /api/sessions/:id/messages — inactive session response shape', () => {
    it('preserves the desktop permission change error for clients to restore the draft', async () => {
        const { app } = createApp({
            sendMessage: async () => {
                throw new SessionControlError('desktop_permission_changed', 'Confirm the permission before sending')
            }
        })
        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'my draft' })
        })
        expect(response.status).toBe(409)
        expect(await response.json()).toEqual({
            error: 'Confirm the permission before sending',
            code: 'desktop_permission_changed'
        })
    })

    it('returns 409 with code "session_inactive" when sending to an inactive session', async () => {
        const { app, sentMessages } = createApp({ active: false })

        const response = await app.request('/api/sessions/session-1/messages', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ text: 'hello', localId: 'local-inactive' })
        })

        expect(response.status).toBe(409)
        const body = await response.json() as { error: string; code: string }
        expect(body.error).toBe('Session is inactive')
        // Web client discriminates this branch via `code` without string-matching
        // the human message; see useSendMessage onError consumer in router.tsx.
        expect(body.code).toBe('session_inactive')
        expect(sentMessages).toHaveLength(0)
    })
})

describe('POST /api/sessions/:id/messages/queued-state', () => {
    it('deduplicates local IDs, forwards the session, and works for inactive sessions', async () => {
        const { app, queuedStateCalls } = createApp({ active: false })

        const response = await app.request('/api/sessions/session-1/messages/queued-state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                localIds: ['queued-2', 'missing-1', 'queued-2', 'invoked-1', 'queued-1']
            })
        })

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({
            queuedLocalIds: ['queued-2', 'queued-1'],
            indeterminateLocalIds: [],
            invokedLocalMessages: [{ localId: 'invoked-1', invokedAt: 1_000 }]
        })
        expect(queuedStateCalls).toEqual([{
            sessionId: 'session-1',
            localIds: ['queued-2', 'missing-1', 'invoked-1', 'queued-1']
        }])
    })

    it('accepts an empty candidate list as a no-op', async () => {
        const { app, queuedStateCalls } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages/queued-state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ localIds: [] })
        })

        expect(response.status).toBe(200)
        expect(await response.json()).toEqual({ queuedLocalIds: [], indeterminateLocalIds: [], invokedLocalMessages: [] })
        expect(queuedStateCalls).toHaveLength(0)
    })

    it.each([
        ['an empty local ID', { localIds: [''] }],
        ['a non-array localIds value', { localIds: 'queued-1' }],
        ['more than 1000 local IDs', { localIds: Array.from({ length: 1001 }, (_, i) => `local-${i}`) }]
    ])('rejects %s', async (_label, body) => {
        const { app, queuedStateCalls } = createApp({})

        const response = await app.request('/api/sessions/session-1/messages/queued-state', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body)
        })

        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ error: 'Invalid body' })
        expect(queuedStateCalls).toHaveLength(0)
    })
})

describe('POST /api/sessions/:id/messages/:messageId/steer', () => {
    it('forwards the steer request to the engine and returns its result', async () => {
        const calls: Array<{ sessionId: string; messageId: string }> = []
        const { app } = createApp({
            steerQueuedMessage: async (sessionId: string, messageId: string) => {
                calls.push({ sessionId, messageId })
                return { status: 'steered', localId: 'local-1' }
            }
        })

        const response = await app.request('/api/sessions/session-1/messages/msg-1/steer', { method: 'POST' })

        expect(response.status).toBe(200)
        expect(calls).toEqual([{ sessionId: 'session-1', messageId: 'msg-1' }])
        expect(await response.json()).toEqual({ status: 'steered', localId: 'local-1' })
    })

    it('rejects inactive sessions', async () => {
        const { app } = createApp({ active: false })

        const response = await app.request('/api/sessions/session-1/messages/msg-1/steer', { method: 'POST' })

        expect(response.status).toBe(409)
        const body = await response.json() as { error: string; code: string }
        expect(body.error).toBe('Session is inactive')
        expect(body.code).toBe('session_inactive')
    })
})
