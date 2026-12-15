import { codexQuestionRequestId, getPendingRequestMap, isDesktopQuestionAnswer, isExpiredCodexQuestion, isPermissionModeAllowedForFlavor } from '@hapi/protocol'
import { SessionControlError } from '@hapi/protocol/rpcMethods'
import { DesktopAnswerBodySchema, PermissionModeSchema } from '@hapi/protocol/schemas'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { PermissionRequestNotFoundError, PermissionResponseRejectedError, RpcTargetMissingError } from '../../sync/rpcGateway'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'
import { requireSessionFromParam, requireSyncEngine, sessionControlFailure } from './guards'

const decisionSchema = z.enum(['approved', 'approved_for_session', 'denied', 'abort'])

// Flat format: Record<string, string[]> (AskUserQuestion)
// Nested format: Record<string, { answers: string[] }> (request_user_input)
const answersSchema = z.union([
    z.record(z.string(), z.array(z.string())),
    z.record(z.string(), z.object({ answers: z.array(z.string()) }))
])

const desktopQuestionSchema = z.object({
    isBlocking: z.literal(false),
    questions: z.tuple([z.object({
        id: z.string().min(1),
        question: z.string().min(1),
        options: z.array(z.object({ label: z.string() })).optional()
    })])
})

const approveBodySchema = z.object({
    mode: PermissionModeSchema.optional(),
    allowTools: z.array(z.string()).optional(),
    decision: decisionSchema.optional(),
    answers: answersSchema.optional()
})

const denyBodySchema = z.object({
    decision: decisionSchema.optional()
})

function permissionFailure(c: Context<WebAppEnv>, error: unknown): Response {
    if (error instanceof PermissionRequestNotFoundError) {
        return c.json({ error: error.message, code: 'permission_request_inactive' }, 409)
    }
    if (error instanceof PermissionResponseRejectedError) {
        return c.json({ error: error.message }, 502)
    }
    if (error instanceof SessionControlError || error instanceof RpcTargetMissingError) {
        return sessionControlFailure(c, error, 'Could not process the request')
    }
    throw error
}

function requirePendingRequest(c: Context<WebAppEnv>, engine: SyncEngine) {
    const access = requireSessionFromParam(c, engine)
    if (access instanceof Response) return access
    const requestId = c.req.param('requestId') ?? ''
    const requests = getPendingRequestMap(access.session.agentState)
    if (!Object.hasOwn(requests, requestId) && isExpiredCodexQuestion(access.session.agentState, requestId)) {
        return permissionFailure(c, new PermissionRequestNotFoundError(requestId))
    }
    if (!access.session.active) return c.json({ error: 'Session is inactive', code: 'session_inactive' }, 409)
    if (!Object.hasOwn(requests, requestId)) {
        const completed = access.session.agentState?.completedRequests
        if (completed && Object.hasOwn(completed, requestId)) {
            return permissionFailure(c, new PermissionRequestNotFoundError(requestId))
        }
        return c.json({ error: 'Request not found', code: 'permission_request_inactive' }, 404)
    }
    return { ...access, requestId }
}

export function createPermissionsRoutes(getSyncEngine: () => SyncEngine | null): Hono<WebAppEnv> {
    const app = new Hono<WebAppEnv>()

    app.post('/sessions/:id/permissions/:requestId/answer', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const body = DesktopAnswerBodySchema.safeParse(await c.req.json().catch(() => null))
        if (!body.success) return c.json({ error: 'Invalid desktop answer' }, 400)

        const request = requirePendingRequest(c, engine)
        if (request instanceof Response) return request
        const { sessionId, session, requestId } = request
        const pending = session.agentState?.requests?.[requestId]
        const metadata = session.metadata
        const input = desktopQuestionSchema.safeParse(pending?.arguments)
        // Bind the advertised ability to this exact root thread and question. A child
        // or an ordinary permission must never be sent as a message to the root.
        if (!pending?.desktopAnswer || pending.tool !== 'request_user_input' || pending.toolCallId !== requestId
            || metadata?.flavor !== 'codex' || !metadata.codexSessionId || !metadata.codexDesktop?.mode
            || metadata.codexDesktop.missing || metadata.conversationHistoryDiverged || metadata.lifecycleState === 'archived'
            || !input.success
            || requestId !== codexQuestionRequestId(metadata.codexSessionId, input.data.questions[0].id)) {
            return c.json({ code: 'desktop_control_unavailable', error: 'Desktop answer unavailable for this request' }, 409)
        }
        const questionIds = Object.keys(body.data.answers)
        if (questionIds[0] !== input.data.questions[0].id) {
            return c.json({ error: 'Answer does not match the pending question' }, 400)
        }
        if (body.data.turnId) {
            const requests = getPendingRequestMap(session.agentState)
            for (const questionId of questionIds) {
                const id = codexQuestionRequestId(metadata.codexSessionId, questionId)
                const request = requests[id]
                const parsed = desktopQuestionSchema.safeParse(request?.arguments)
                if (request?.desktopAnswer !== pending.desktopAnswer || request.desktopQuestionTurnId !== body.data.turnId
                    || request.tool !== 'request_user_input' || request.toolCallId !== id
                    || !parsed.success || parsed.data.questions[0].id !== questionId) {
                    return permissionFailure(c, new PermissionRequestNotFoundError(id))
                }
                const choices = parsed.data.questions[0].options?.map(option => option.label) ?? []
                if (!isDesktopQuestionAnswer(body.data.answers[questionId]!.answers, choices)) {
                    return c.json({ error: 'Invalid answer for this question' }, 400)
                }
            }
        }
        try {
            return c.json(await engine.answerDesktopQuestion(sessionId, { id: requestId, ...body.data }))
        } catch (error) {
            return permissionFailure(c, error)
        }
    })

    app.post('/sessions/:id/permissions/:requestId/approve', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const request = requirePendingRequest(c, engine)
        if (request instanceof Response) return request
        const { sessionId, session, requestId } = request

        const json = await c.req.json().catch(() => null)
        const parsed = approveBodySchema.safeParse(json ?? {})
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        const mode = parsed.data.mode
        if (mode !== undefined) {
            const flavor = session.metadata?.flavor ?? 'claude'
            if (!isPermissionModeAllowedForFlavor(mode, flavor)) {
                return c.json({ error: 'Invalid permission mode for session flavor' }, 400)
            }
        }
        const allowTools = parsed.data.allowTools
        const decision = parsed.data.decision
        const answers = parsed.data.answers
        try {
            await engine.approvePermission(sessionId, requestId, mode, allowTools, decision, answers)
        } catch (error) {
            return permissionFailure(c, error)
        }
        return c.json({ ok: true })
    })

    app.post('/sessions/:id/permissions/:requestId/deny', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) {
            return engine
        }

        const request = requirePendingRequest(c, engine)
        if (request instanceof Response) return request
        const { sessionId, requestId } = request

        const json = await c.req.json().catch(() => null)
        const parsed = denyBodySchema.safeParse(json ?? {})
        if (!parsed.success) {
            return c.json({ error: 'Invalid body' }, 400)
        }

        try {
            await engine.denyPermission(sessionId, requestId, parsed.data.decision)
        } catch (error) {
            return permissionFailure(c, error)
        }
        return c.json({ ok: true })
    })

    app.post('/sessions/:id/permissions/:requestId/check-control', async (c) => {
        const engine = requireSyncEngine(c, getSyncEngine)
        if (engine instanceof Response) return engine
        const request = requirePendingRequest(c, engine)
        if (request instanceof Response) return request

        try {
            await engine.checkPermissionControl(request.sessionId, request.requestId)
        } catch (error) {
            return permissionFailure(c, error)
        }
        return c.json({ ok: true })
    })

    return app
}
