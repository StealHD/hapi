import { DesktopAnswerResultSchema, type DesktopAnswerRequest, type DesktopAnswerResult } from '@hapi/protocol/schemas'
import type { AgentFlavor, CodexCollaborationMode, CopilotAgentMode, PermissionMode } from '@hapi/protocol/types'
import { DEFAULT_RPC_TIMEOUT_MS, getSessionStopPreparationMethod, PERMISSION_REQUEST_NOT_FOUND_MESSAGE, RPC_METHODS, SESSION_CONTROL_ERRORS, SessionControlError, type SessionControlErrorCode, type SessionStopPreparationLease } from '@hapi/protocol/rpcMethods'
import {
    UsageQueryResultSchema,
    UsageQuerySettingsResponseSchema,
    type UsageQueryAgent,
    type UsageQueryAgentSettings,
    type UsageQueryResult,
    type UsageQuerySettingsResponse,
    type UsageQueryTemplate
} from '@hapi/protocol/usageQuery'
import {
    ArchiveCodexSessionRpcResponseSchema,
    AgentAvailabilityResponseSchema,
    AgentQuotasResponseSchema,
    CursorChatStoreStatusSchema,
    ListCodexSessionsRpcResponseSchema,
    ListOpencodeSessionsRpcResponseSchema,
    ListPiSessionsRpcResponseSchema,
    PrepareCursorImportRpcResponseSchema
} from '@hapi/protocol/apiTypes'
import type { PrepareCursorImportRpcResponse } from '@hapi/protocol/apiTypes'
import { ListLocalSessionsRpcResponseSchema } from '@hapi/protocol/localTranscript'
import type { ListLocalSessionsRpcResponse, LocalSessionFlavor } from '@hapi/protocol/localTranscript'
import type {
    AbortChunkedUploadResponse,
    AgyModelsResponse,
    ClaudeModelsResponse,
    AgentAvailabilityResponse,
    AgentQuotasResponse,
    CodexModelSummary,
    CodexModelsResponse,
    CommandResponse,
    CursorModelSummary,
    CursorModelsResponse,
    CursorChatStoreStatus,
    DeleteUploadResponse,
    DirectoryEntry,
    DshModelsResponse,
    FileReadResponse,
    GeneratedImageResponse,
    ImplementCodexPlanResult,
    InitChunkedUploadRequest,
    InitChunkedUploadResponse,
    CopilotModelsResponse,
    CopilotReasoningEffortResponse,
    GrokModelsResponse,
    KimiModelsResponse,
    KimiReasoningEffortResponse,
    GrokReasoningEffortResponse,
    ListDirectoryResponse,
    ListCodexSessionsRpcResponse,
    ListPiSessionsRpcResponse,
    ListOpencodeSessionsRpcResponse,
    ArchiveCodexSessionRpcResponse,
    OpencodeModelsResponse,
    OpencodeModelSummary,
    OpencodeModelVariantsResponse,
    OpencodeReasoningEffortResponse,
    PathExistsResponse,
    PiModelsResponse,
    SlashCommandsResponse,
    StatFilesResponse,
    UploadChunkResponse,
    UploadFileResponse,
    WorkspaceReadFileRequest,
    WorkspaceListDirectoryRequest,
    WorkspaceStatFilesRequest,
    WorkspaceGitStatusRequest,
    WorkspaceGitDiffNumstatRequest,
    WorkspaceGitDiffFileRequest,
    WorkspaceRipgrepRequest
} from '@hapi/protocol/apiTypes'
import type { Server } from 'socket.io'
import { requestNamespace } from '../utils/requestNamespace'
import type { RpcKind, RpcRegistry } from '../socket/rpcRegistry'

const MODEL_LIST_RPC_TIMEOUT_MS = 120_000
// Codex can spend 30s awaiting startup after preflight and process creation.
const CODEX_SPAWN_RPC_TIMEOUT_MS = 60_000
const UPLOAD_CHUNK_RPC_TIMEOUT_MS = 60_000

export class RunnerStopRpcError extends Error {
    constructor(readonly timedOut: boolean, cause: unknown) {
        super('Runner stop acknowledgement was not received', { cause })
        this.name = 'RunnerStopRpcError'
    }
}

/**
 * tiann/hapi#916: thrown by {@link RpcGateway.rpcCall} when the target CLI is
 * unreachable (handler not registered or socket disconnected). Callers can
 * narrow on this to treat "CLI gone" as a benign condition (e.g. archive
 * still succeeds at the hub level) without swallowing real RPC errors like
 * timeouts or protocol failures.
 */
export class RpcTargetMissingError extends Error {
    readonly code: 'handler-not-registered' | 'socket-disconnected'
    readonly method: string

    constructor(method: string, reason: 'handler-not-registered' | 'socket-disconnected') {
        super(reason === 'handler-not-registered'
            ? `RPC handler not registered: ${method}`
            : `RPC socket disconnected: ${method}`)
        this.name = 'RpcTargetMissingError'
        this.code = reason
        this.method = method
    }
}

/**
 * The CLI no longer has this permission request pending — most often because
 * it was already answered, or canceled on the agent side (e.g. Claude Code
 * sent a control_cancel_request for it) before this answer arrived.
 */
export class PermissionRequestNotFoundError extends Error {
    constructor(requestId: string) {
        super(`Permission request is no longer active: ${requestId}`)
        this.name = 'PermissionRequestNotFoundError'
    }
}

export class PermissionResponseRejectedError extends Error {}

async function awaitRunnerReply(request: Promise<unknown>): Promise<unknown> {
    return request.catch((error: unknown) => {
        if (error instanceof RpcTargetMissingError) throw error
        throw new SessionControlError('operation_unconfirmed', 'The Runner did not confirm the operation. Check the session before retrying.')
    })
}

/**
 * Only control operations use this interpretation. Other RPCs deliberately
 * return structured failure results to their own callers.
 */
async function controlReply(method: string, request: Promise<unknown>): Promise<unknown> {
    const response = await awaitRunnerReply(request)
    if (!response || typeof response !== 'object') return response
    const reply = response as Record<string, unknown>
    if (reply.error === 'Method not found') {
        throw new RpcTargetMissingError(method, 'handler-not-registered')
    }
    if (typeof reply.error === 'string' || reply.success === false || reply.ok === false) {
        const candidate = reply.code as SessionControlErrorCode
        const code = SESSION_CONTROL_ERRORS.includes(candidate) ? candidate : 'operation_rejected'
        const message = typeof reply.error === 'string' && reply.error.trim() ? reply.error : 'The Runner rejected the operation.'
        throw new SessionControlError(code, message)
    }
    return response
}

function requireControlAcknowledgement(accepted: boolean): void {
    if (!accepted) {
        throw new SessionControlError('operation_unconfirmed', 'The Runner returned an invalid acknowledgement.')
    }
}

function isActionAck(reply: unknown): boolean {
    // Existing launchers return void on success. Pi returns an explicit success.
    if (reply == null || reply === true) return true
    if (typeof reply !== 'object') return false
    const result = reply as Record<string, unknown>
    return result.success === true || result.ok === true
}

function assertPermissionResponseAccepted(response: unknown, requestId: string): void {
    if (!response || typeof response !== 'object') return
    const { error, code } = response as Record<string, unknown>
    if (error === PERMISSION_REQUEST_NOT_FOUND_MESSAGE) throw new PermissionRequestNotFoundError(requestId)
    if (typeof error !== 'string') return
    const controlCode = code as SessionControlErrorCode
    if (SESSION_CONTROL_ERRORS.includes(controlCode)) throw new SessionControlError(controlCode, error)
    throw new PermissionResponseRejectedError(error)
}

export type RpcCommandResponse = CommandResponse
export type FileSearchOptions = {
    query: string
    limit: number
}
export type RpcReadFileResponse = FileReadResponse
export type RpcGeneratedImageResponse = GeneratedImageResponse
export type RpcUploadFileResponse = UploadFileResponse
export type RpcDeleteUploadResponse = DeleteUploadResponse
export type RpcDirectoryEntry = DirectoryEntry
export type RpcListDirectoryResponse = ListDirectoryResponse
export type RpcStatFilesResponse = StatFilesResponse
export type RpcPathExistsResponse = PathExistsResponse
export type RpcCodexModel = CodexModelSummary
export type RpcListCodexModelsResponse = CodexModelsResponse
export type RpcListCodexSessionsResponse = ListCodexSessionsRpcResponse
export type RpcListPiSessionsResponse = ListPiSessionsRpcResponse
export type RpcListOpencodeSessionsResponse = ListOpencodeSessionsRpcResponse
export type RpcArchiveCodexSessionResponse = ArchiveCodexSessionRpcResponse
export type RpcCursorModel = CursorModelSummary
export type RpcListCursorModelsResponse = CursorModelsResponse
export type RpcCursorChatStoreStatus = CursorChatStoreStatus
export type RpcOpencodeModel = OpencodeModelSummary
export type RpcListOpencodeModelsResponse = OpencodeModelsResponse
export type RpcListOpencodeModelVariantsResponse = OpencodeModelVariantsResponse
export type RpcListGrokModelsResponse = GrokModelsResponse
export type RpcListCopilotModelsResponse = CopilotModelsResponse
export type RpcListKimiModelsResponse = KimiModelsResponse
export type RpcListGrokReasoningEffortOptionsResponse = GrokReasoningEffortResponse
export type RpcListOpencodeReasoningEffortOptionsResponse = OpencodeReasoningEffortResponse
export type RpcListAgyModelsResponse = AgyModelsResponse
export type RpcListDshModelsResponse = DshModelsResponse
export type RpcListPiModelsResponse = PiModelsResponse
export type RpcListClaudeModelsResponse = ClaudeModelsResponse
export type RpcUsageQuerySettingsResponse = UsageQuerySettingsResponse
export type RpcUsageQueryResult = UsageQueryResult

export class RpcGateway {
    constructor(
        private readonly io: Server,
        private readonly rpcRegistry: RpcRegistry,
        private readonly namespaceOf?: (kind: RpcKind, id: string) => string | undefined
    ) {
    }

    async approvePermission(
        sessionId: string,
        requestId: string,
        mode?: PermissionMode,
        allowTools?: string[],
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort',
        answers?: Record<string, string[]> | Record<string, { answers: string[] }>
    ): Promise<void> {
        const response = await awaitRunnerReply(this.sessionRpc(sessionId, RPC_METHODS.Permission, {
            id: requestId,
            approved: true,
            mode,
            allowTools,
            decision,
            answers
        }))
        assertPermissionResponseAccepted(response, requestId)
    }

    async denyPermission(
        sessionId: string,
        requestId: string,
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort'
    ): Promise<void> {
        const response = await awaitRunnerReply(this.sessionRpc(sessionId, RPC_METHODS.Permission, {
            id: requestId,
            approved: false,
            decision
        }))
        assertPermissionResponseAccepted(response, requestId)
    }

    async answerDesktopQuestion(sessionId: string, request: DesktopAnswerRequest): Promise<DesktopAnswerResult> {
        const reply = await this.controlSessionRpc(sessionId, RPC_METHODS.AnswerDesktopQuestion, request)
        const result = DesktopAnswerResultSchema.safeParse(reply)
        if (!result.success) throw new SessionControlError('operation_unconfirmed', 'The Runner did not confirm the answer status.')
        return result.data
    }

    async checkPermissionControl(sessionId: string, requestId: string): Promise<void> {
        const reply = await this.controlSessionRpc(sessionId, RPC_METHODS.CheckPermissionControl, { id: requestId })
        requireControlAcknowledgement(reply !== null && typeof reply === 'object'
            && 'ok' in reply && reply.ok === true)
    }

    async abortSession(sessionId: string, expectedTurnId?: string): Promise<void> {
        const reply = await this.controlSessionRpc(sessionId, RPC_METHODS.Abort, { reason: 'User aborted', expectedTurnId })
        requireControlAcknowledgement(isActionAck(reply))
    }

    async switchSession(sessionId: string, to: 'remote' | 'local'): Promise<void> {
        const reply = await this.controlSessionRpc(sessionId, RPC_METHODS.Switch, { to })
        requireControlAcknowledgement(isActionAck(reply))
    }

    async requestSessionConfig(
        sessionId: string,
        config: {
            permissionMode?: PermissionMode
            model?: { provider: string; modelId: string } | string | null
            modelReasoningEffort?: string | null
            effort?: string | null
            serviceTier?: string | null
            collaborationMode?: CodexCollaborationMode
            copilotAgentMode?: CopilotAgentMode
            autoBridgeTransientModelErrors?: boolean
        }
    ): Promise<unknown> {
        return await this.controlSessionRpc(sessionId, RPC_METHODS.SetSessionConfig, config)
    }

    async killSession(sessionId: string, options: {
        prepareOnly?: boolean; expectedMachineId?: string; expectedPid?: number; expectedProcessStartMarker?: string; preparationLease?: SessionStopPreparationLease
    } = {}): Promise<{ pid?: number; machineId?: string; processStartMarker?: string; preparationLease?: SessionStopPreparationLease }> {
        let method: string = RPC_METHODS.KillSession
        if (options.prepareOnly) {
            if (!options.expectedMachineId || !options.expectedPid || !options.expectedProcessStartMarker) {
                throw new Error('Process shutdown preparation requires machine and process generation')
            }
            method = getSessionStopPreparationMethod(options.expectedMachineId, options.expectedPid)
        }
        const result = await this.sessionRpc(sessionId, method, options)
        if (result && typeof result === 'object' && ('error' in result || ('success' in result && result.success === false))) {
            throw new Error(typeof (result as { error?: unknown }).error === 'string'
                ? (result as { error: string }).error : 'Session shutdown was not confirmed')
        }
        if (!result || typeof result !== 'object') return {}
        const pid = (result as { pid?: unknown }).pid
        const processStartMarker = (result as { processStartMarker?: unknown }).processStartMarker
        const preparationLease = (result as { preparationLease?: SessionStopPreparationLease }).preparationLease
        const machineId = (result as { machineId?: unknown }).machineId
        return {
            ...(typeof pid === 'number' ? { pid } : {}),
            ...(typeof processStartMarker === 'string' ? { processStartMarker } : {}),
            ...(preparationLease ? { preparationLease } : {}),
            ...(typeof machineId === 'string' ? { machineId } : {}),
        }
    }

    async stopRunnerSession(
        machineId: string,
        sessionId: string,
        opts?: { processStartMarker?: string; timeoutMs?: number }
    ): Promise<'stopped' | 'already_gone' | 'still_alive' | 'unknown'> {
        const timeoutMs = opts?.timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS
        const started = performance.now()
        let result: unknown
        try {
            result = await this.machineRpc(machineId, RPC_METHODS.StopSession, {
                sessionId,
                ...(opts?.processStartMarker ? { processStartMarker: opts.processStartMarker } : {}),
            }, timeoutMs)
        } catch (error) {
            if (error instanceof RpcTargetMissingError) throw error
            // Ack timeout does not cancel the remote stop. Preserve uncertainty
            // instead of claiming that the process is definitely still alive.
            throw new RunnerStopRpcError(performance.now() - started >= timeoutMs, error)
        }
        const status = result && typeof result === 'object' ? (result as { status?: unknown }).status : undefined
        if (status === 'stopped' || status === 'already_gone' || status === 'still_alive' || status === 'unknown') return status
        throw new Error('Unexpected stop-session response')
    }

    async handoffSessionToLocal(sessionId: string): Promise<void> {
        await this.sessionRpc(sessionId, RPC_METHODS.HandoffLocal, {})
    }

    async bridgeModelError(
        sessionId: string,
        payload: {
            eventId: string
            atTs: number
            kind: string
            rawSnippet: string
            lastUserMessage?: string
            priorAssistantClaimsDone: boolean
            transient: boolean
            bridgedForEventId?: string
            retriedAndFailed?: boolean
            supersededByUserTurn?: boolean
            bridgeable?: boolean
        }
    ): Promise<{ ok: boolean; reason?: string }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.BridgeModelError, payload) as {
            ok: boolean
            reason?: string
        }
    }

    async spawnSession(
        machineId: string,
        directory: string,
        agent: AgentFlavor = 'claude',
        model?: string,
        modelReasoningEffort?: string,
        yolo?: boolean,
        sessionType?: 'simple' | 'worktree',
        worktreeName?: string,
        resumeSessionId?: string,
        effort?: string,
        permissionMode?: PermissionMode,
        serviceTier?: string,
        existingSessionId?: string,
        collaborationMode?: CodexCollaborationMode,
        copilotAgentMode?: CopilotAgentMode,
        startingMode?: 'remote' | 'pty',
        // Hub session id for this spawn (preallocated stub or reopen). Runner
        // stamps `--existing-session-id` or `--hapi-session-id` by flavor; the
        // latter is adopt-stub (create/getOrCreate with id), not reopen.
        forkSession?: boolean,
        /** Fresh machine-spawn stub — distinct from reopen existingSessionId. */
        reservedSessionId?: string,
        /** Claude: resume the spawned child truncated to this entry uuid. */
        resumeSessionAt?: string,
        approvedNewDirectoryCreation?: boolean
    ): Promise<
        | { type: 'success'; sessionId: string }
        | {
            type: 'error'
            message: string
            code?: 'agent_unavailable' | 'outside_workspace_roots' | 'directory_missing'
            agent?: AgentFlavor
            /** Explicit false = no OS child; stub safe to delete (#1911 B3). */
            childStarted?: boolean
        }
    > {
        try {
            const result = await this.machineRpc(
                machineId,
                RPC_METHODS.SpawnHappySession,
                {
                    type: 'spawn-in-directory',
                    directory,
                    agent,
                    model,
                    modelReasoningEffort,
                    yolo,
                    sessionType,
                    worktreeName,
                    resumeSessionId,
                    effort,
                    permissionMode,
                    serviceTier,
                    existingSessionId,
                    reservedSessionId,
                    // Local HTTP / tracking may still read sessionId; prefer
                    // reserved stub id, then reopen id.
                    sessionId: reservedSessionId ?? existingSessionId,
                    collaborationMode,
                    copilotAgentMode,
                    startingMode,
                    forkSession: forkSession === true,
                    resumeSessionAt,
                    approvedNewDirectoryCreation
                },
                agent === 'codex' ? CODEX_SPAWN_RPC_TIMEOUT_MS : DEFAULT_RPC_TIMEOUT_MS
            )
            if (result && typeof result === 'object') {
                const obj = result as Record<string, unknown>
                if (obj.type === 'success' && typeof obj.sessionId === 'string') {
                    return { type: 'success', sessionId: obj.sessionId }
                }
                if (obj.type === 'error' && typeof obj.errorMessage === 'string') {
                    const code = obj.code === 'agent_unavailable' || obj.code === 'outside_workspace_roots'
                        ? obj.code
                        : undefined
                    const unavailableAgent = typeof obj.agent === 'string' ? obj.agent as AgentFlavor : undefined
                    const childStarted = obj.childStarted === false ? false : undefined
                    return {
                        type: 'error',
                        message: obj.errorMessage,
                        ...(code ? { code } : {}),
                        ...(unavailableAgent ? { agent: unavailableAgent } : {}),
                        ...(childStarted === false ? { childStarted: false } : {}),
                    }
                }
                if (obj.type === 'requestToApproveDirectoryCreation' && typeof obj.directory === 'string') {
                    return {
                        type: 'error',
                        message: `Directory creation requires approval: ${obj.directory}`,
                        ...(approvedNewDirectoryCreation === false ? { code: 'directory_missing' as const } : {}),
                        childStarted: false,
                    }
                }
                if (typeof obj.error === 'string') {
                    return { type: 'error', message: obj.error }
                }
                if (obj.type !== 'success' && typeof obj.message === 'string') {
                    return { type: 'error', message: obj.message }
                }
            }
            const details = typeof result === 'string'
                ? result
                : (() => {
                    try {
                        return JSON.stringify(result)
                    } catch {
                        return String(result)
                    }
                })()
            return { type: 'error', message: `Unexpected spawn result: ${details}` }
        } catch (error) {
            // Ambiguous: the machine RPC may have started a child before failing.
            // Do not claim childStarted: false — hub keeps the stub.
            return { type: 'error', message: error instanceof Error ? error.message : String(error) }
        }
    }

    async listMachineDirectory(machineId: string, path: string, includeHidden?: boolean): Promise<RpcListDirectoryResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListMachineDirectory, { path, includeHidden }) as RpcListDirectoryResponse | unknown
        if (!result || typeof result !== 'object') {
            return { success: false, error: 'Unexpected list-directory result' }
        }
        return result as RpcListDirectoryResponse
    }

    async getAgentAvailability(machineId: string): Promise<AgentAvailabilityResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.AgentAvailability, {})
        return AgentAvailabilityResponseSchema.parse(result)
    }

    async getUsageQuerySettings(machineId: string, agent: UsageQueryAgent): Promise<RpcUsageQuerySettingsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQueryGetSettings, { agent })
        return UsageQuerySettingsResponseSchema.parse(result)
    }

    async saveUsageQuerySettings(
        machineId: string,
        agent: UsageQueryAgent,
        settings: UsageQueryAgentSettings
    ): Promise<RpcUsageQuerySettingsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQuerySaveSettings, {
            agent,
            ...settings
        })
        return UsageQuerySettingsResponseSchema.parse(result)
    }

    async testUsageQueryTemplate(
        machineId: string,
        agent: UsageQueryAgent,
        template: UsageQueryTemplate
    ): Promise<RpcUsageQueryResult> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQueryTest, { agent, template })
        return UsageQueryResultSchema.parse(result)
    }

    async queryUsage(
        machineId: string,
        agent: UsageQueryAgent,
        force = false
    ): Promise<RpcUsageQueryResult> {
        const result = await this.machineRpc(machineId, RPC_METHODS.UsageQuery, { agent, force })
        return UsageQueryResultSchema.parse(result)
    }

    async getAgentQuotas(machineId: string, options?: { refresh?: boolean }): Promise<AgentQuotasResponse> {
        const params = options?.refresh ? { refresh: true } : {}
        const result = await this.machineRpc(machineId, RPC_METHODS.AgentQuotas, params, 20_000)
        return AgentQuotasResponseSchema.parse(result)
    }

    async checkPathsExist(machineId: string, paths: string[]): Promise<PathExistsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.PathExists, { paths }) as RpcPathExistsResponse | unknown
        if (!result || typeof result !== 'object') {
            throw new Error('Unexpected path-exists result')
        }

        const existsValue = (result as RpcPathExistsResponse).exists
        if (!existsValue || typeof existsValue !== 'object') {
            throw new Error('Unexpected path-exists result')
        }

        const exists: Record<string, boolean> = {}
        for (const [key, value] of Object.entries(existsValue)) {
            exists[key] = value === true
        }
        const outsideWorkspaceRoots = Array.isArray((result as RpcPathExistsResponse).outsideWorkspaceRoots)
            ? (result as RpcPathExistsResponse).outsideWorkspaceRoots?.filter((path): path is string => typeof path === 'string')
            : undefined
        return {
            exists,
            ...(outsideWorkspaceRoots?.length ? { outsideWorkspaceRoots } : {}),
        }
    }

    async getCursorChatStoreStatus(
        machineId: string,
        workspacePath: string,
        cursorSessionId: string,
        homeDir?: string
    ): Promise<RpcCursorChatStoreStatus> {
        const result = await this.machineRpc(
            machineId,
            RPC_METHODS.CursorChatStoreStatus,
            { workspacePath, cursorSessionId, homeDir }
        )
        return CursorChatStoreStatusSchema.parse(result)
    }

    async stopRunner(machineId: string): Promise<void> {
        const result = await controlReply(`${machineId}:${RPC_METHODS.StopRunner}`, this.machineRpc(machineId, RPC_METHODS.StopRunner, {})) as { message?: unknown } | null
        requireControlAcknowledgement(result?.message === 'Runner stop request acknowledged')
    }

    async getGitStatus(sessionId: string, cwd?: string): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitStatus, { cwd }) as RpcCommandResponse
    }

    async getGitDiffNumstat(sessionId: string, options: { cwd?: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitDiffNumstat, options) as RpcCommandResponse
    }

    async getGitDiffFile(sessionId: string, options: { cwd?: string; filePath: string; staged?: boolean }): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.GitDiffFile, options) as RpcCommandResponse
    }

    async readSessionFile(sessionId: string, path: string, options?: { maxBytes?: number }): Promise<RpcReadFileResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ReadFile, { path, ...options }) as RpcReadFileResponse
    }

    async readGeneratedImage(sessionId: string, imageId: string): Promise<RpcGeneratedImageResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ReadGeneratedImage, { id: imageId }) as RpcGeneratedImageResponse
    }

    async listDirectory(sessionId: string, path: string): Promise<RpcListDirectoryResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListDirectory, { path }) as RpcListDirectoryResponse
    }

    async statFiles(sessionId: string, paths: string[]): Promise<RpcStatFilesResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.StatFiles, { paths }) as RpcStatFilesResponse
    }

    async uploadFile(sessionId: string, filename: string, content: string, mimeType: string): Promise<RpcUploadFileResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.UploadFile, { sessionId, filename, content, mimeType }) as RpcUploadFileResponse
    }

    async initChunkedUpload(sessionId: string, request: InitChunkedUploadRequest): Promise<InitChunkedUploadResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.UploadInit, { sessionId, ...request }) as InitChunkedUploadResponse
    }

    async uploadFileChunk(sessionId: string, uploadId: string, index: number, content: string): Promise<UploadChunkResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.UploadChunk,
            { sessionId, uploadId, index, content },
            UPLOAD_CHUNK_RPC_TIMEOUT_MS
        ) as UploadChunkResponse
    }

    async finalizeChunkedUpload(sessionId: string, uploadId: string): Promise<RpcUploadFileResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.UploadFinalize,
            { sessionId, uploadId },
            UPLOAD_CHUNK_RPC_TIMEOUT_MS
        ) as RpcUploadFileResponse
    }

    async abortChunkedUpload(sessionId: string, uploadId: string): Promise<AbortChunkedUploadResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.UploadAbort, { sessionId, uploadId }) as AbortChunkedUploadResponse
    }

    async deleteUploadFile(sessionId: string, path: string): Promise<RpcDeleteUploadResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.DeleteUpload, { sessionId, path }) as RpcDeleteUploadResponse
    }

    async readWorkspaceFile(machineId: string, request: WorkspaceReadFileRequest): Promise<RpcReadFileResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceReadFile, request) as RpcReadFileResponse
    }

    async listWorkspaceDirectory(machineId: string, request: WorkspaceListDirectoryRequest): Promise<RpcListDirectoryResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceListDirectory, request) as RpcListDirectoryResponse
    }

    async statWorkspaceFiles(machineId: string, request: WorkspaceStatFilesRequest): Promise<RpcStatFilesResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceStatFiles, request) as RpcStatFilesResponse
    }

    async getWorkspaceGitStatus(machineId: string, request: WorkspaceGitStatusRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitStatus, request) as RpcCommandResponse
    }

    async getWorkspaceGitDiffNumstat(machineId: string, request: WorkspaceGitDiffNumstatRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitDiffNumstat, request) as RpcCommandResponse
    }

    async getWorkspaceGitDiffFile(machineId: string, request: WorkspaceGitDiffFileRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceGitDiffFile, request) as RpcCommandResponse
    }

    async runRipgrep(sessionId: string, args: string[], cwd?: string, fileSearch?: FileSearchOptions): Promise<RpcCommandResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.Ripgrep, { args, cwd, fileSearch }) as RpcCommandResponse
    }

    async runWorkspaceRipgrep(machineId: string, request: WorkspaceRipgrepRequest): Promise<RpcCommandResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.WorkspaceRipgrep, request) as RpcCommandResponse
    }

    async listSlashCommands(sessionId: string, agent: string): Promise<SlashCommandsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListSlashCommands, { agent }) as SlashCommandsResponse
    }

    async listSkills(sessionId: string, flavor?: string): Promise<{
        success: boolean
        skills?: Array<{ name: string; description?: string }>
        error?: string
    }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListSkills, { flavor }) as {
            success: boolean
            skills?: Array<{ name: string; description?: string }>
            error?: string
        }
    }

    async listCodexModelsForMachine(machineId: string): Promise<RpcListCodexModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListCodexModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListCodexModelsResponse
    }

    async listOpencodeModelVariantsForMachine(machineId: string, cwd?: string | null): Promise<RpcListOpencodeModelVariantsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListOpencodeModelVariants, { cwd: cwd ?? null }, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListOpencodeModelVariantsResponse
    }

    async listCodexModelsForSession(sessionId: string): Promise<RpcListCodexModelsResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ListCodexModels,
            {},
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListCodexModelsResponse
    }

    async listCodexSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListCodexSessionsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListCodexSessions, { cwd: cwd ?? null, sessionIds }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ListCodexSessionsRpcResponseSchema.parse(result)
    }

    async listPiSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListPiSessionsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListPiSessions, { cwd: cwd ?? null, sessionIds }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ListPiSessionsRpcResponseSchema.parse(result)
    }

    async listOpencodeSessionsForMachine(machineId: string, cwd?: string | null, sessionIds?: string[]): Promise<RpcListOpencodeSessionsResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ListOpencodeSessions, { cwd: cwd ?? null, sessionIds }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ListOpencodeSessionsRpcResponseSchema.parse(result)
    }

    async archiveCodexSessionForMachine(machineId: string, sessionId: string): Promise<RpcArchiveCodexSessionResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ArchiveCodexSession, { sessionId }, MODEL_LIST_RPC_TIMEOUT_MS)
        return ArchiveCodexSessionRpcResponseSchema.parse(result)
    }

    async watchCodexDesktop(sessionId: string): Promise<void> {
        const reply = await this.controlSessionRpc(sessionId, RPC_METHODS.WatchCodexDesktop, {})
        requireControlAcknowledgement(reply === true)
    }

    async checkCodexDesktopPermission(sessionId: string, permissionMode: PermissionMode): Promise<void> {
        const result = await this.controlSessionRpc(sessionId, RPC_METHODS.CheckCodexDesktopPermission, {
            permissionMode
        }) as { permissionMode?: unknown } | null
        requireControlAcknowledgement(result?.permissionMode === permissionMode)
    }

    async codexProjectIndex(machineId: string, request: import('@hapi/protocol/schemas').CodexProjectRequest): Promise<unknown> {
        return this.machineRpc(machineId, RPC_METHODS.CodexProjectIndex, request, 60_000)
    }

    async codexDesktop(machineId: string, request: import('@hapi/protocol/schemas').CodexDesktopRequest): Promise<unknown> {
        return this.machineRpc(machineId, RPC_METHODS.CodexDesktop, request, 60_000)
    }

    async listLocalSessionsForMachine(machineId: string, params: {
        flavor: LocalSessionFlavor
        cwd?: string | null
        sessionIds?: string[] | null
    }): Promise<ListLocalSessionsRpcResponse> {
        const result = await this.machineRpc(
            machineId,
            RPC_METHODS.ListLocalSessions,
            { flavor: params.flavor, cwd: params.cwd ?? null, sessionIds: params.sessionIds ?? undefined },
            MODEL_LIST_RPC_TIMEOUT_MS
        )
        return ListLocalSessionsRpcResponseSchema.parse(result)
    }

    async prepareCursorImportForMachine(
        machineId: string,
        uuid: string,
        workspacePath?: string | null
    ): Promise<PrepareCursorImportRpcResponse> {
        // ACP verify can take tens of seconds; reuse the long list timeout.
        const result = await this.machineRpc(
            machineId,
            RPC_METHODS.PrepareCursorImport,
            { uuid, workspacePath: workspacePath ?? null },
            MODEL_LIST_RPC_TIMEOUT_MS
        )
        return PrepareCursorImportRpcResponseSchema.parse(result)
    }

    async listCursorModelsForSession(sessionId: string): Promise<RpcListCursorModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListCursorModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListCursorModelsResponse
    }

    async listCursorModelsForMachine(machineId: string): Promise<RpcListCursorModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListCursorModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListCursorModelsResponse
    }

    async listOpencodeModelsForSession(sessionId: string): Promise<RpcListOpencodeModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListOpencodeModels, {}) as RpcListOpencodeModelsResponse
    }

    async listOpencodeModelsForCwd(machineId: string, cwd: string): Promise<RpcListOpencodeModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListOpencodeModelsForCwd, { cwd }) as RpcListOpencodeModelsResponse
    }

    async listGrokModelsForCwd(machineId: string, cwd: string): Promise<RpcListGrokModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListGrokModelsForCwd, { cwd }) as RpcListGrokModelsResponse
    }

    async listGrokModelsForSession(sessionId: string): Promise<RpcListGrokModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListGrokModels, {}) as RpcListGrokModelsResponse
    }

    async listDshModelsForMachine(machineId: string): Promise<RpcListDshModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListDshModelsForMachine, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListDshModelsResponse
    }

    async listDshModelsForSession(sessionId: string): Promise<RpcListDshModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListDshModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListDshModelsResponse
    }

    async listGrokReasoningEffortOptionsForSession(sessionId: string): Promise<RpcListGrokReasoningEffortOptionsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListGrokReasoningEffortOptions, {}) as RpcListGrokReasoningEffortOptionsResponse
    }

    async listCopilotModelsForCwd(machineId: string, cwd: string): Promise<RpcListCopilotModelsResponse> {
        return await this.machineRpc(
            machineId,
            RPC_METHODS.ListCopilotModelsForCwd,
            { cwd },
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListCopilotModelsResponse
    }

    async listCopilotReasoningEffortOptionsForSession(sessionId: string): Promise<CopilotReasoningEffortResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListCopilotReasoningEffortOptions, {}) as CopilotReasoningEffortResponse
    }

    async listCopilotModelsForSession(sessionId: string): Promise<RpcListCopilotModelsResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ListCopilotModels,
            {},
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListCopilotModelsResponse
    }

    async listKimiModelsForCwd(machineId: string, cwd: string): Promise<RpcListKimiModelsResponse> {
        return await this.machineRpc(
            machineId,
            RPC_METHODS.ListKimiModelsForCwd,
            { cwd },
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListKimiModelsResponse
    }

    /**
     * Active-session Kimi discovery. The probe runs in the CLI that owns the
     * session, so it works without a background runner on the machine.
     */
    async listKimiReasoningEffortOptionsForSession(sessionId: string): Promise<KimiReasoningEffortResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListKimiReasoningEffortOptions, {}) as KimiReasoningEffortResponse
    }

    async listKimiModelsForSession(sessionId: string): Promise<RpcListKimiModelsResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ListKimiModels,
            {},
            MODEL_LIST_RPC_TIMEOUT_MS
        ) as RpcListKimiModelsResponse
    }

    /** Generic Pi RPC call — routes all Pi-specific session RPCs through
     *  a single entry point instead of per-method wrappers. */
    async callPiRpc<T = unknown>(sessionId: string, method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<T> {
        return await this.sessionRpc(sessionId, method, params ?? {}, timeoutMs ?? DEFAULT_RPC_TIMEOUT_MS) as T
    }

    /**
     * Ask the CLI to deliver one queued message into the active Pi turn
     * (Pi native steer). Only the pi flavor registers this handler.
     */
    async steerQueuedMessage(
        sessionId: string,
        localId: string,
        options?: { automatic?: boolean; expectedTurnId?: string }
    ): Promise<{ steered: boolean; error?: string }> {
        return await this.sessionRpc(sessionId, RPC_METHODS.SteerQueuedMessage, { localId, ...options }) as {
            steered: boolean
            error?: string
        }
    }

    async forkConversation(
        sessionId: string,
        params: { messageLocalId?: string; latestCompleted?: boolean; lastTurnId?: string }
    ): Promise<import('@hapi/protocol/apiTypes').ForkConversationRpcResponse> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.ForkConversation,
            params,
            120_000
        ) as import('@hapi/protocol/apiTypes').ForkConversationRpcResponse
    }

    /** Ask a preview-capable shared runtime where its fork boundary sits. */
    async previewForkBoundary(
        sessionId: string,
        params: import('@hapi/protocol/apiTypes').PreviewForkBoundaryRequest
    ): Promise<import('@hapi/protocol/apiTypes').PreviewForkBoundaryResult> {
        // A CLI handler failure arrives as a RESOLVED {error} envelope
        // (RpcHandlerManager serializes thrown errors), not a rejected RPC:
        // unwrapped, the cast would answer the preview with a cut of
        // undefineds instead of the runtime failure.
        const result = await this.sessionRpc(
            sessionId,
            RPC_METHODS.PreviewForkBoundary,
            params,
            30_000
        ) as import('@hapi/protocol/apiTypes').PreviewForkBoundaryResult & { error?: unknown }
        if (typeof result?.error === 'string' && result.error) throw new Error(result.error)
        return result
    }

    async forkArchivedCodex(machineId: string, request: import('@hapi/protocol/apiTypes').ForkArchivedCodexRequest): Promise<import('@hapi/protocol/apiTypes').ForkArchivedCodexResponse> {
        const result = await this.machineRpc(machineId, RPC_METHODS.ForkArchivedCodex, request, 120_000) as Record<string, unknown>
        if (typeof result?.error === 'string') return { error: result.error, rollbackSafe: result.rollbackSafe === true }
        if (typeof result?.nativeSessionId !== 'string' || !result.nativeSessionId) throw new Error('Native archived fork did not return a session id')
        return { nativeSessionId: result.nativeSessionId }
    }

    async clearConversation(sessionId: string): Promise<{ sessionId: string }> {
        const result = await this.controlSessionRpc(sessionId, RPC_METHODS.ClearConversation, {}, 120_000) as { sessionId?: unknown } | null
        if (typeof result?.sessionId !== 'string' || !result.sessionId) {
            throw new SessionControlError('operation_unconfirmed', 'The Runner did not confirm a new conversation.')
        }
        return { sessionId: result.sessionId }
    }

    async implementCodexPlan(sessionId: string, planId: string): Promise<ImplementCodexPlanResult> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ImplementCodexPlan, { planId }, 60_000) as ImplementCodexPlanResult
    }

    async rewindConversation(
        sessionId: string,
        params: { messageLocalId: string; discardedThroughSeq?: number; opencodeRewind?: import('@hapi/protocol/schemas').OpenCodeRewindOperation }
    ): Promise<import('@hapi/protocol/apiTypes').RewindConversationRpcResult> {
        return await this.sessionRpc(
            sessionId,
            RPC_METHODS.RewindConversation,
            params,
            120_000
        ) as import('@hapi/protocol/apiTypes').RewindConversationRpcResult
    }

    async listOpencodeReasoningEffortOptionsForSession(sessionId: string): Promise<RpcListOpencodeReasoningEffortOptionsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListOpencodeReasoningEffortOptions, {}) as RpcListOpencodeReasoningEffortOptionsResponse
    }

    async listAgyModelsForMachine(machineId: string, options?: { refresh?: boolean }): Promise<RpcListAgyModelsResponse> {
        const params = { refresh: options?.refresh === true }
        return await this.machineRpc(machineId, RPC_METHODS.ListAgyModels, params, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListAgyModelsResponse
    }

    async listPiModelsForMachine(machineId: string): Promise<RpcListPiModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListPiModelsForMachine, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListPiModelsResponse
    }

    async listPiModelsForSession(sessionId: string): Promise<RpcListPiModelsResponse> {
        return await this.sessionRpc(sessionId, RPC_METHODS.ListPiModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListPiModelsResponse
    }

    async listClaudeModelsForMachine(machineId: string): Promise<RpcListClaudeModelsResponse> {
        return await this.machineRpc(machineId, RPC_METHODS.ListClaudeModels, {}, MODEL_LIST_RPC_TIMEOUT_MS) as RpcListClaudeModelsResponse
    }

    private async sessionRpc(
        sessionId: string,
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS
    ): Promise<unknown> {
        return await this.rpcCall('session', sessionId, method, params, timeoutMs)
    }

    private controlSessionRpc(sessionId: string, method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
        return controlReply(`${sessionId}:${method}`, this.sessionRpc(sessionId, method, params, timeoutMs))
    }

    private async machineRpc(
        machineId: string,
        method: string,
        params: unknown,
        timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS
    ): Promise<unknown> {
        return await this.rpcCall('machine', machineId, method, params, timeoutMs)
    }

    private async rpcCall(kind: RpcKind, id: string, name: string, params: unknown, timeoutMs: number): Promise<unknown> {
        const method = id + ':' + name
        const namespace = this.namespaceOf ? this.namespaceOf(kind, id) : 'default'
        const caller = requestNamespace.getStore()
        if (!namespace || (caller && caller !== namespace)) {
            throw new RpcTargetMissingError(method, 'handler-not-registered')
        }
        const socketId = this.rpcRegistry.getSocketIdForMethod(method, namespace, kind)
        if (!socketId) {
            throw new RpcTargetMissingError(method, 'handler-not-registered')
        }

        const socket = this.io.of('/cli').sockets.get(socketId)
        if (!socket || (this.namespaceOf && socket.data?.namespace !== namespace)) {
            throw new RpcTargetMissingError(method, 'socket-disconnected')
        }

        const response = await socket.timeout(timeoutMs).emitWithAck('rpc-request', {
            method,
            params: JSON.stringify(params)
        }) as unknown

        if (typeof response !== 'string') {
            return response
        }

        try {
            return JSON.parse(response) as unknown
        } catch {
            return response
        }
    }
}
