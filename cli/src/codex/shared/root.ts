import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SessionBootstrapResult } from '@/agent/sessionFactory';
import type { ApiSessionClient } from '@/api/apiSession';
import { SESSION_KEEP_ALIVE_INTERVAL_MS } from '@/api/keepAlive';
import { logger } from '@/ui/logger';
import { withRetry } from '@/utils/time';
import { listSlashCommands } from '@/modules/common/slashCommands';
import { normalizeCodexModel } from '@/modules/common/codexModels';
import { formatMessageWithAttachments } from '@/utils/attachmentFormatter';
import { RPC_METHODS, SessionControlError } from '@hapi/protocol/rpcMethods';
import { AbortSessionRequestSchema, ImplementCodexPlanRequestSchema, type ImplementCodexPlanResult } from '@hapi/protocol/apiTypes';
import { CodexAppServerClient, isIndeterminateError } from '../codexAppServerClient';
import { buildHapiMcpBridge, type HapiMcpBridge } from '../utils/buildHapiMcpBridge';
import { buildUserInputFromMessage } from '../utils/appServerConfig';
import { resolveCodexPermissionModeConfig } from '../utils/permissionModeConfig';
import { resolveCodexSlashCommand } from '../utils/slashCommands';
import { windowsServiceTier } from '../utils/codexCompactionSummary';
import { parseReasoningEffortValue } from '../utils/reasoningEffort';
import { SharedCodexPermissions } from './permissions';
import { SharedCodexAsyncQuestions } from './asyncQuestions';
import { createWindowsDesktopWake } from '@/member/windowsDesktopWake';
import { sendWindowsAnswer } from './windowsAnswerOwner';
import { DesktopAnswers, type DesktopWake } from './desktopAnswers';
import { readNativeHistory, type Snapshot } from './desktopHistory';
import { SharedCodexQueue } from './queue';
import { SharedCodexProjection, inputText, userMessageDisplayText } from './projection';
import { getCodexSystemPrompt } from '../utils/systemPrompt';
import { record, string } from './gateway';
import { initializeSharedClient, type SharedLaunchOptions } from './launch';
import { inheritedSandbox, settingsMatch } from './settings';
import { planImplementationMessageId, planProposalForItem, planProposalForTurn } from './plan';

type RuntimeSettings = NonNullable<Parameters<ApiSessionClient['keepAlive']>[2]>;
export type RootHost = {
    directory: string; generation: string; endpoint: string; token?: string;
    attached?: boolean;
    desktop?: 'view' | 'desktop' | 'background';
    desktopWake?: DesktopWake;
    windowsDesktop?: { source: { home: string; binary: string }; authorize: () => Promise<void> };
    validateDesktopAnswer?(thread: Record<string, unknown>): Promise<void>;
    beforeSubscribe?(threadId: string): Promise<void>;
    validateHistory?(threadId: string, thread: unknown): Promise<void | readonly (string | null)[]>;
    desktopReplayIds?: ReadonlySet<string>;
    settingsFor(threadId: string): Record<string, unknown> | undefined;
    create(method: 'thread/start' | 'thread/fork', params: Record<string, unknown>, parent?: SharedCodexRoot): Promise<SharedCodexRoot>;
    end(root: SharedCodexRoot, nativeArchive?: boolean, reason?: 'unavailable' | 'history-changed' | 'archived'): Promise<void>;
};
const SettingsSchema = z.object({
    permissionMode: z.enum(['default', 'read-only', 'autoReview', 'yolo']).optional(),
    model: z.string().min(1).optional(), modelReasoningEffort: z.string().nullable().optional(),
    collaborationMode: z.enum(['default', 'plan']).optional(),
    serviceTier: z.enum(['fast', 'standard']).nullable().optional(),
    personality: z.enum(['friendly', 'pragmatic', 'none']).optional()
});

function nativePermissionSettings(mode: NonNullable<z.infer<typeof SettingsSchema>['permissionMode']>) {
    const { approvalPolicy, sandboxPolicy } = resolveCodexPermissionModeConfig(mode);
    return { approvalPolicy, sandboxPolicy, approvalsReviewer: mode === 'autoReview' ? 'auto_review' : 'user' };
}

function inProgressTurnId(thread: Record<string, unknown>): string | undefined {
    const turns = Array.isArray(thread.turns) ? thread.turns.map(record) : [];
    return string(turns.find(turn => turn.status === 'inProgress')?.id);
}

/** One immutable HAPI identity + independent subscription for one root. */
export class SharedCodexRoot {
    readonly client: CodexAppServerClient;
    readonly session: ApiSessionClient;
    bridge!: HapiMcpBridge;
    threadId = '';
    private permissions!: SharedCodexPermissions;
    private asyncQuestions!: SharedCodexAsyncQuestions;
    private desktopAnswers?: DesktopAnswers;
    private queue!: SharedCodexQueue;
    private projection!: SharedCodexProjection;
    private readonly children = new Map<string, SharedCodexProjection>();
    private readonly ancestry = new Map<string, string | null>();
    private heartbeat?: ReturnType<typeof setInterval>;
    private work: Promise<unknown> = Promise.resolve();
    private notifications = Promise.resolve();
    private currentTurn: string | undefined;
    private desktopState?: RootHost['desktop'] | 'queue';
    private lastInput = 0;
    private lastViewed = Date.now();
    private holdingForInput = false;
    private settingsHeldAt = 0;
    private lastNativeUpdate?: number;
    private verifySameSecond = false;
    private lastWriterCheck = 0;
    private windowsAnswerReceived = false;
    private answerCheck?: ReturnType<typeof setTimeout>;
    get desktopMode() { return this.desktopState; }
    get hasDesktopInput() { return this.lastInput > 0; }
    get desktopViewExpired() { return Date.now() - this.lastViewed >= 45_000; }
    // Ephemeral observations only: dequeue/compaction never prove acceptance.
    private readonly dequeuedInputs = new Set<string>();
    private deliveryTurn?: string;
    private compactingTurn?: string;
    private publishedCompactionIds?: string;
    private latestTurn?: { id: string; status: string; planId?: string };
    private publishedPlanId: string | null | undefined;
    private submittingPlan = false;
    private publishedActiveTurnId: string | null | undefined;
    private interruptInFlight = false;
    private lastAcknowledgedInterrupt?: string;
    private turnRevision = 0;
    private settingsRevision = 0;
    private refreshing?: Promise<void>;
    private interrupted = false;
    private closed = false;
    private stopping = false;
    private closing?: Promise<void>;
    private readonly controls = new Set<Promise<unknown>>();
    private reconnecting = false;
    private settings: RuntimeSettings = {};
    // An independent desktop reader sees persisted model fields, not a
    // settings acknowledgement. Never use these values to authorize a change.
    private desktopPreview?: Pick<RuntimeSettings, 'model' | 'modelReasoningEffort' | 'serviceTier'>;
    private settingsNative: Record<string, unknown> = {};
    private settingsNotification?: Record<string, unknown>;
    private readonly settingsListeners = new Set<() => void>();
    private ready!: () => void;
    private readonly bound = new Promise<void>(resolve => { this.ready = resolve; });

    constructor(readonly bootstrap: SessionBootstrapResult, private readonly host: RootHost) {
        this.session = bootstrap.session;
        this.desktopState = host.desktop;
        const windows = host.windowsDesktop;
        this.client = new CodexAppServerClient({ endpoint: host.endpoint, token: host.token, cwd: bootstrap.workingDirectory,
            ...(windows ? {
                binary: windows.source.binary, codexHome: windows.source.home,
                authorizeMutation: async (_method: string, params: unknown) => {
                    if (!this.threadId || record(params).threadId !== this.threadId) throw new Error('Unexpected desktop thread');
                    await windows.authorize();
                }
            } : {})
        });
        this.client.setNotificationHandler((method, params) => {
            if (this.host.attached && ['thread/reverted', 'thread/rolledBack'].includes(method)
                && (record(params).threadId === this.threadId || this.children.has(String(record(params).threadId)))) {
                this.invalidateHistory(); return;
            }
            if (method === 'serverRequest/resolved') {
                this.permissions?.resolved(string(record(params).threadId) ?? '', record(params).requestId); return;
            }
            if (method === 'thread/settings/updated' && record(params).threadId === this.threadId) this.acceptSettings(record(record(params).threadSettings));
            if (record(params).threadId === this.threadId) {
                if (method === 'turn/started') {
                    this.turnRevision++; this.currentTurn = string(record(record(params).turn).id); this.interrupted = false;
                    if (this.currentTurn) this.latestTurn = { id: this.currentTurn, status: 'inProgress' };
                    this.publishSteering();
                }
                if (method === 'turn/completed' && (!this.currentTurn || record(record(params).turn).id === this.currentTurn)) {
                    this.turnRevision++; this.currentTurn = undefined; this.interrupted = record(record(params).turn).status === 'interrupted';
                    if (!this.host.attached && record(record(params).turn).status === 'completed') this.session.updateMetadata(metadata => ({ ...metadata,
                        capabilities: { ...metadata.capabilities, conversationHistory: { ...metadata.capabilities?.conversationHistory,
                            forkLatestCompleted: true } } }));
                    this.publishSteering();
                }
                const p = record(params);
                if (method === 'item/completed' && this.latestTurn && this.latestTurn.id === p.turnId) {
                    const planId = planProposalForItem(this.threadId, this.latestTurn.id, p.item);
                    if (planId) { this.turnRevision++; this.latestTurn.planId = planId; }
                }
                if (method === 'turn/completed') {
                    const turn = record(p.turn);
                    const id = string(turn.id);
                    if (id && (!this.latestTurn || this.latestTurn.id === id)) {
                        this.latestTurn = { id, status: string(turn.status) ?? 'unknown',
                            planId: planProposalForTurn(this.threadId, turn) ?? this.latestTurn?.planId };
                    }
                }
                this.publishPlan();
            }
            const receivedAt = Date.now();
            const modelAtReceipt = record(params).threadId === this.threadId ? this.settings.model ?? undefined : undefined;
            this.notifications = this.notifications.then(() => this.notification(method, params, modelAtReceipt, receivedAt)).catch(error => {
                logger.debug('[Codex shared] projection', error);
                this.failAttached();
            });
        });
        this.client.setTransportAbandonedHandler(() => {
            if (this.host.attached) {
                this.stopAccepting();
                void this.host.end(this, false, 'unavailable').catch(error => logger.debug('[Codex attached] disconnect', error));
            } else void this.reconnect();
        });
        this.session.onUserMessage((message, localId) => {
            this.lastInput = Date.now();
            this.work = this.work.catch(() => {}).then(async () => {
                await this.bound;
                if (this.closed || this.stopping) return;
                if (this.host.attached) await this.refresh();
                if (this.closed || this.stopping) return;
                if (this.desktopState === 'view' || this.desktopState === 'queue') await this.acquireForInput();
                const id = localId ?? randomUUID();
                const text = formatMessageWithAttachments(message.content.text, message.content.attachments);
                const resolved = text.trim().startsWith('/') ? await this.queue.command(id, () => this.command(text)) : text;
                if (resolved === null) { this.session.emitMessagesConsumed([id], { clearQueuedThinkingGrace: true }); return; }
                // Compute the batch key now: this.settings may have changed
                // while this message waited behind earlier queued work (e.g. a
                // settings-updating slash command) or while hydration
                // populated them. Capturing it at callback arrival would merge
                // across the configuration change.
                const batchKey = JSON.stringify({
                    ...this.settings,
                    fallbackModel: message.meta?.fallbackModel ?? null,
                    customSystemPrompt: message.meta?.customSystemPrompt ?? null,
                    appendSystemPrompt: message.meta?.appendSystemPrompt ?? null,
                    allowedTools: message.meta?.allowedTools ?? null,
                    disallowedTools: message.meta?.disallowedTools ?? null
                });
                await this.queue.enqueue(id, buildUserInputFromMessage(resolved), this.interrupted,
                    this.desktopState || text.trim().startsWith('/') || message.meta?.isNativeQueuedMessage ? undefined : batchKey);
                this.holdingForInput = false;
            }).catch(error => this.notice(`Message not confirmed: ${error instanceof Error ? error.message : error}. Inspect the queue before retrying.`));
        });
        this.session.onCancelQueuedMessage(async id => { await this.bound; return this.stopping ? 'indeterminate' : this.queue.cancel(id); });
        // Absence from history is NOT proof an uncertain mutation failed.
        this.session.onRetryQueuedMessage(async id => {
            await this.bound;
            if (this.stopping) return false;
            await this.refresh();
            return ['rejected', 'canceled', 'released'].includes(this.queue.state(id) ?? '');
        });
        this.session.onReconnect(() => {
            if (!this.threadId || this.closed || this.stopping) return;
            const wasActivated = Boolean(this.heartbeat);
            // An emitted socket packet is not a durable hub acknowledgement.
            // Replay final native history with stable IDs after every reconnect.
            // The native turn keeps running across a hub-only reconnect, so the
            // active generation ledger must survive it.
            this.projection?.resetAfterHubReconnect();
            this.publishedActiveTurnId = undefined;
            this.publishedPlanId = undefined;
            this.publishedCompactionIds = undefined;
            void this.refresh().then(() => this.refreshChildren(false)).then(() => this.queue.replay())
                .then(() => {
                    // Hub restart loses its ephemeral readiness fence. Replay
                    // it only after native revalidation and completed activation.
                    if (wasActivated && this.heartbeat && !this.closed && !this.stopping && this.client.isInitialized()) this.session.emitSessionReady();
                })
                .catch(error => { logger.debug('[Codex shared] hub resync', error); this.failAttached(); });
        });
    }

    private publishDesktopMode(): void {
        const mode = this.desktopState;
        if (mode) this.session.updateMetadata(meta => meta.codexDesktop
            ? { ...meta, codexDesktop: { ...meta.codexDesktop, mode } } : meta);
    }

    private async resumeDesktopThread(): Promise<void> {
        const revision = this.settingsRevision;
        const response = record(await this.client.request('thread/resume', { threadId: this.threadId, excludeTurns: true }));
        // A newer notification is a fuller snapshot than the resume response.
        if (this.settingsRevision === revision) this.acceptSettings(response);
        this.windowsAnswerReceived = false;
        this.desktopState = 'background';
    }

    private async acquireForInput(queueWhenOwned = true): Promise<void> {
        try {
            await this.resumeDesktopThread();
        } catch (error) {
            // Only this explicit native rejection proves another writer owns the thread.
            // Never repeat an uncertain resume or enqueue to a different thread.
            if (!(error instanceof Error) || !error.message.includes('already has an active writer')) throw error;
            if (!queueWhenOwned) throw new SessionControlError('desktop_control_unavailable', this.host.windowsDesktop
                ? 'Windows controls this thread. Change settings on the computer.'
                : 'Another Mac client controls this thread. Change settings there or retry after it releases the thread.');
            this.desktopState = 'queue';
        }
        this.publishDesktopMode();
    }

    private async prepareDesktopSettings(retryModeChange = false): Promise<void> {
        // A queue owner can exit while the phone stays open. Only a fresh,
        // explicit mode choice retries here. Never enqueue a setting.
        if (this.desktopState === 'view' || (this.host.windowsDesktop && retryModeChange && this.desktopState === 'queue')) {
            await this.acquireForInput(false);
        }
        if (this.desktopState === 'queue') {
            throw new SessionControlError('desktop_control_unavailable', this.host.windowsDesktop
                ? 'Windows controls this thread. Change settings on the computer.'
                : 'Another Mac client controls this thread. Change settings there or reconnect after it releases the thread.');
        }
        if (this.stopping || this.closed || this.reconnecting) throw new Error('Codex is reconnecting or stopping');
    }

    private holdDesktopForInput(): void {
        if (this.desktopState === 'background') {
            this.lastViewed = Date.now();
            this.settingsHeldAt = this.lastViewed;
            this.holdingForInput = true;
        }
    }

    private observeDesktopModel(thread: Record<string, unknown>, revision: number): boolean {
        if (!this.host.windowsDesktop || (this.desktopState !== 'view' && this.desktopState !== 'queue') || thread.id !== this.threadId
            || this.stopping || this.closed || revision !== this.settingsRevision) return false;
        const model = string(thread.model)?.trim() || null;
        const modelReasoningEffort = string(thread.reasoningEffort)?.trim() || null;
        const serviceTier = 'serviceTier' in thread ? windowsServiceTier(thread.serviceTier) : this.projection.windowsTier(thread);
        if (this.desktopPreview?.model === model && this.desktopPreview.modelReasoningEffort === modelReasoningEffort
            && this.desktopPreview.serviceTier === serviceTier) return false;
        this.desktopPreview = { model, modelReasoningEffort, serviceTier };
        return true;
    }

    async pollDesktop(): Promise<void> {
        if (this.stopping || this.closed) return;
        const revision = this.settingsRevision;
        const thread = record(record(await this.client.request('thread/read', { threadId: this.threadId, includeTurns: false })).thread);
        // Skip full replay for an unchanged preview. Pending inputs need positive proof of consumption.
        if (!this.windowsAnswerReceived && !this.queue.hasAnswers && !this.queue.hasUnsettled
            && !this.currentTurn && !this.verifySameSecond && this.lastNativeUpdate === thread.updatedAt) {
            if (this.host.windowsDesktop) await this.projection.pollWindowsReadings(thread);
            // Model changes need not advance the history timestamp.
            if (this.observeDesktopModel(thread, revision)) this.alive();
            return;
        }
        await this.refresh();
        // An owner may exit after accepting an input but before dequeuing it.
        // Resume only an outstanding, positively identified mobile queue entry.
        if (this.desktopState === 'queue' && this.queue.hasUnsettled && Date.now() - this.lastWriterCheck > 5000) {
            this.lastWriterCheck = Date.now();
            const retry = this.work.catch(() => {}).then(async () => {
                if (this.desktopState !== 'queue' || this.stopping) return;
                const pending = await this.queue.list();
                if (this.queue.canResumePending(pending)) await this.acquireForInput();
            });
            this.work = retry;
            await retry;
        }
    }

    async canReleaseDesktop(): Promise<boolean> {
        const work = this.work;
        await work.catch(() => {});
        await this.notifications;
        const idle = () => !this.stopping && !this.closed && work === this.work && !this.currentTurn
            && (!this.holdingForInput || (this.host.windowsDesktop ? Date.now() - this.settingsHeldAt >= 45_000 : this.desktopViewExpired))
            && !(this.host.windowsDesktop && this.queue.hasAnswers)
            && !this.compactingTurn && !this.submittingPlan && !this.controls.size && !this.permissions.hasPending
            && !this.asyncQuestions.hasPending && !this.queue.hasUnsettled && !this.refreshing && Date.now() - this.lastInput >= 500;
        if (!idle() || (await this.queue.list()).length) return false;
        if (this.desktopState === 'background') {
            await this.discoverChildren();
            for (const threadId of [this.threadId, ...this.children.keys()]) {
                const thread = record(record(await this.client.request('thread/read', { threadId, includeTurns: false })).thread);
                if (record(thread.status).type === 'active' || (Array.isArray(thread.backgroundTasks) && thread.backgroundTasks.length)) return false;
                if (threadId !== this.threadId) {
                    const page = record(await this.client.request('thread/queue/list', { threadId, limit: 1 }));
                    if (!Array.isArray(page.data) || page.data.length) return false;
                }
            }
        }
        return idle();
    }

    /** The host's approval hooks: a wait for the user is not generation time. */
    private readonly userWaitFor = (threadId: string): ((endedAt: number) => void) | undefined =>
        threadId === this.threadId ? this.projection?.beginUserWait(Date.now()) : undefined;

    /**
     * Seeds a thread this runtime just created (thread/start) to zero
     * cumulative usage so its first round's tok/s is measurable. Never call
     * for resumed or forked threads: their totals arrive through the
     * app-server's attach-time usage replay and already include inherited
     * history.
     */
    seedFreshUsage(): void {
        this.projection.seedFreshUsage();
    }

    async prepare(): Promise<void> {
        // Descendants share this bridge. The projection applies successful
        // root title calls so a child cannot rename the parent session.
        if (!this.host.attached) this.bridge = await buildHapiMcpBridge(this.session, { exportSessionEnv: false, emitTitleSummary: false,
            skillLookup: { workingDirectory: this.bootstrap.workingDirectory, flavor: 'codex' } });
        await initializeSharedClient(this.client);
        this.asyncQuestions = new SharedCodexAsyncQuestions(this.session, (threadId, text, id) => this.submitQuestionAnswer(threadId, text, id),
            this.bootstrap.sessionInfo.agentState?.completedRequests, this.host.desktopReplayIds);
        this.registerPermissionHandlers(this.host.generation);
    }
    private registerPermissionHandlers(generation: string): void {
        this.permissions = new SharedCodexPermissions(this.session, this.client, generation,
            reply => this.asyncQuestions.answer(reply), this.userWaitFor, {
                pendingAsyncThread: id => this.asyncQuestions.pendingThread(id),
                canDismiss: id => this.desktopAnswers?.isReady(id) ?? false,
                verify: (threadId, allowAcquire, asyncQuestion, id, dismiss) => this.host.attached
                    ? this.serializeSettings(() => this.preparePermissionControl(threadId, allowAcquire, asyncQuestion, id, dismiss))
                    : this.preparePermissionControl(threadId, allowAcquire, asyncQuestion, id, dismiss),
                reportError: (threadId, error) => this.permissionFailure(threadId, error)
            });
        this.client.setServerRequestHandler(request => { void this.receiveRequest(request); });
    }
    private assertPermissionConnection(): void {
        if (this.closed || this.stopping || this.reconnecting || !this.client.isInitialized()) {
            throw new SessionControlError('operation_unconfirmed', 'Reconnect to Codex and check the request before retrying.');
        }
    }
    private permissionThreadUnavailable(threadId: string): never {
        if (threadId === this.threadId && this.desktopState === 'background') {
            this.desktopState = 'view';
            this.publishDesktopMode();
        }
        throw new SessionControlError('permission_thread_unavailable', 'The thread is not loaded in this Codex connection. Reconnect and check the request.');
    }
    private permissionFailure(threadId: string, error: unknown): never {
        if (isIndeterminateError(error)) {
            throw new SessionControlError('operation_unconfirmed', 'Codex did not confirm this operation. Check the request before retrying.');
        }
        if (error instanceof Error && error.message.includes('already has an active writer')) {
            if (threadId === this.threadId && (this.desktopState === 'view' || this.desktopState === 'background' || this.desktopState === 'queue')) {
                this.desktopState = 'queue';
                this.publishDesktopMode();
            }
            throw new SessionControlError('desktop_control_unavailable', this.host.windowsDesktop
                ? 'Answer this request on the Windows computer.' : 'Answer this request on the Mac that controls the conversation.');
        }
        if (error instanceof Error && /^thread (?:not found\b|.*\bnot loaded\b)/i.test(error.message)) {
            this.permissionThreadUnavailable(threadId);
        }
        throw error;
    }
    private async preparePermissionControl(threadId: string, allowAcquire: boolean, asyncQuestion: boolean,
        id: string, dismiss = false): Promise<void> {
        this.assertPermissionConnection();
        if (asyncQuestion && (this.desktopState === 'view' || this.desktopState === 'queue')) {
            // Recheck the read-only snapshot before acquiring control or dismissing a card.
            await this.verifyAsyncQuestion(threadId, id, true);
            if (dismiss) return;
        }
        if (this.desktopState === 'view' || this.desktopState === 'queue') {
            if (!allowAcquire) {
                if (this.desktopState === 'queue') {
                    throw new SessionControlError('desktop_control_unavailable', this.host.windowsDesktop
                        ? 'Answer this request on the Windows computer.' : 'Answer this request on the Mac that controls the conversation.');
                }
                throw new SessionControlError('permission_control_check_required', 'Check whether HAPI can control this conversation before answering.');
            }
            try {
                await this.resumeDesktopThread();
            } catch (error) {
                this.permissionFailure(this.threadId, error);
            }
            this.publishDesktopMode();
        }
        // A native approval belongs to this connection's pending callback. An
        // async question is transcript data and can have been answered elsewhere.
        if (asyncQuestion) await this.verifyAsyncQuestion(threadId, id, false);
        this.assertPermissionConnection();
    }

    private async verifyAsyncQuestion(threadId: string, id: string, readOnly: boolean): Promise<void> {
        const revision = this.turnRevision;
        try {
            const thread = await this.readThread(threadId, true);
            if (thread.id !== threadId || (!readOnly && record(thread.status).type === 'notLoaded')) {
                this.permissionThreadUnavailable(threadId);
            }
            if (threadId === this.threadId) await this.host.validateDesktopAnswer?.(thread);
            await this.host.validateHistory?.(threadId, thread);
            this.assertPermissionConnection();
            const fresh = threadId !== this.threadId || revision === this.turnRevision;
            this.asyncQuestions.history(threadId, thread, fresh);
            if (!fresh || !this.asyncQuestions.current(id, thread)) {
                throw new SessionControlError('permission_request_inactive', 'Question is no longer current.');
            }
            if (threadId === this.threadId) this.currentTurn = inProgressTurnId(thread);
        } catch (error) {
            this.permissionFailure(threadId, error);
        }
    }
    private async submitQuestionAnswer(threadId: string, text: string, clientUserMessageId: string): Promise<void> {
        this.assertPermissionConnection();
        const operation = (async () => {
            const turnId = threadId === this.threadId ? this.currentTurn : inProgressTurnId(await this.readThread(threadId));
            this.assertPermissionConnection();
            const params = { threadId, clientUserMessageId, input: [{ type: 'text', text }] };
            await this.client.request(turnId ? 'turn/steer' : 'turn/start', { ...params, ...(turnId ? { expectedTurnId: turnId } : {}) });
        })();
        this.controls.add(operation);
        try { await operation; } finally { this.controls.delete(operation); }
    }
    private async projectHistory(projection: SharedCodexProjection, thread: unknown, replayChildLifecycle = true, revision = this.turnRevision): Promise<void> {
        const hashes = await this.host.validateHistory?.(projection.threadId, thread);
        this.asyncQuestions.history(projection.threadId, thread, projection.threadId !== this.threadId || revision === this.turnRevision);
        await projection.history(thread, replayChildLifecycle, hashes || undefined);
    }
    private async receiveRequest(request: { id: string | number; method: string; params: unknown }): Promise<void> {
        await this.bound;
        if (this.closed || this.stopping) return;
        if (this.host.attached) {
            try { await this.refresh(); } catch { return; }
            if (this.closed || this.stopping) return;
        }
        const threadId = string(record(request.params).threadId);
        // App-server automatically subscribes every initialized connection to
        // newly created threads, including siblings. Never answer their calls.
        if (threadId && await this.ownsThread(threadId)) this.permissions.receive(request);
    }
    private async ownsThread(threadId: string): Promise<boolean> {
        const visited = new Set<string>();
        let candidate: string | null = threadId;
        while (candidate && !visited.has(candidate)) {
            if (candidate === this.threadId) return true;
            visited.add(candidate);
            if (!this.ancestry.has(candidate)) {
                try {
                    const thread = record(record(await this.client.request('thread/read', { threadId: candidate, includeTurns: false })).thread);
                    this.ancestry.set(candidate, string(thread.parentThreadId) ?? null);
                } catch { return false; }
            }
            candidate = this.ancestry.get(candidate) ?? null;
        }
        return false;
    }
    config(params: Record<string, unknown>): Record<string, unknown> {
        if (this.host.attached) throw new Error('An attached runtime cannot inject native configuration');
        return { ...params, cwd: params.cwd ?? this.bootstrap.workingDirectory,
            developerInstructions: params.developerInstructions ?? getCodexSystemPrompt(), config: {
            ...record(params.config), 'mcp_servers.hapi': this.bridge.mcpServers.hapi,
            'shell_environment_policy.set.HAPI_SESSION_ID': this.session.sessionId
        } };
    }
    async bind(threadId: string, response: Record<string, unknown>, subscribe: boolean, verified?: Map<string, Snapshot>): Promise<void> {
        if (this.threadId && this.threadId !== threadId) throw new Error('Cannot retarget a shared HAPI session');
        this.threadId = threadId;
        this.publishDesktopMode();
        this.queue = new SharedCodexQueue(this.client, threadId, join(this.host.directory, `${this.session.sessionId}.queue.json`),
            (ids, steered) => {
                this.session.emitMessagesConsumed(ids, { steered });
                for (const id of ids) this.dequeuedInputs.delete(id);
                this.publishCompaction();
            }, ids => this.session.emitSteerIndeterminate(ids),
            (id, input) => this.session.syncNativeQueuedMessage(id, input === null ? null : inputText(input)),
            ids => this.session.setSteerDeliveryState(ids, 'queued'), this.host.windowsDesktop ? 'windows' : Boolean(this.desktopState));
        await this.queue.load();
        if (this.desktopState) {
            this.desktopAnswers = new DesktopAnswers({
                queue: this.queue, questions: this.asyncQuestions, client: this.client,
                wake: this.host.desktopWake ?? (this.host.windowsDesktop
                    ? createWindowsDesktopWake(threadId, this.host.windowsDesktop.source) : undefined),
                windowsWriter: this.host.windowsDesktop ? {
                    dispatch: async payload => {
                        const windows = this.host.windowsDesktop!;
                        if (process.platform !== 'win32' || !process.env.HAPI_HOME) return 'absent';
                        return sendWindowsAnswer(process.env.HAPI_HOME, windows.source.home, windows.source.binary, payload, async () => {
                            await windows.authorize();
                            this.assertPermissionConnection();
                        });
                    },
                    received: () => { this.windowsAnswerReceived = this.desktopState === 'queue'; },
                    check: () => this.host.windowsDesktop!.authorize().then(() => true, () => false),
                    acquire: async () => {
                        await this.acquireForInput();
                        return this.desktopState === 'queue' ? 'busy' : 'acquired';
                    }
                } : undefined,
                ownsThread: () => this.desktopState === 'desktop' || this.desktopState === 'background',
                assertActive: () => this.assertPermissionConnection(),
                read: async () => {
                    const revision = this.turnRevision;
                    const thread = await this.readThread(threadId, true);
                    if (thread.id !== threadId || (thread.cwd && thread.cwd !== this.bootstrap.workingDirectory)
                        || thread.archived || thread.archivedAt || thread.parentThreadId || thread.attachedToThreadId
                        || thread.ephemeral || (thread.threadSource != null && thread.threadSource !== 'user')) {
                        this.permissionThreadUnavailable(threadId);
                    }
                    await this.host.validateDesktopAnswer?.(thread);
                    await this.host.validateHistory?.(threadId, thread);
                    this.assertPermissionConnection();
                    this.asyncQuestions.history(threadId, thread, revision === this.turnRevision);
                    if (this.turnRevision !== revision) throw new SessionControlError('permission_request_inactive', 'Turn changed during verification.');
                    if (this.turnRevision === revision) this.currentTurn = inProgressTurnId(thread);
                    return thread;
                },
                direct: (text, id) => this.submitQuestionAnswer(threadId, text, id)
            });
        }
        this.projection = new SharedCodexProjection(this.session, threadId, (id, content) => this.queue.committed(id, content),
            undefined, async () => record(await this.client.request('thread/read', { threadId, includeTurns: false })).thread,
            (threadId, item, turnId, replay) => this.asyncQuestions.observeItem(threadId, item, turnId, replay), this.host.desktopReplayIds,
            {
                previous: this.bootstrap.sessionInfo.agentState?.codexContextUsage,
                windowsDesktop: !!this.host.windowsDesktop,
                publishTurn: (codexTurnUsage, codexSessionTokens) => {
                    if (!this.stopping && !this.closed && this.threadId === threadId) {
                        this.session.updateAgentState(state => this.host.windowsDesktop
                            ? { ...state, codexTurnUsage, codexSessionTokens }
                            : { ...state, codexTurnUsage });
                    }
                },
                publish: codexContextUsage => {
                    if (!this.stopping && !this.closed) this.session.updateAgentState(state => ({ ...state, codexContextUsage }));
                }
            });
        this.session.updateMetadata(metadata => ({ ...metadata, codexSessionId: threadId, capabilities: {
            ...metadata.capabilities, concurrentClients: true, terminal: !this.host.attached,
            // In-place rewind needs a native + hub commit barrier. Do not
            // advertise a destructive operation we cannot make atomic yet.
            conversationHistory: { forkCurrent: !this.host.attached, forkAtMessage: !this.host.attached, forkLatestCompleted: false, rewindToMessage: false, forkPreview: true }
        } }));
        this.session.updateAgentState(state => ({ ...state, controlledByUser: false, startingMode: undefined, codexPlanProposalId: null, codexCompactionPendingMessageIds: [], requests: {},
            completedRequests: { ...state.completedRequests, ...Object.fromEntries(Object.entries(state.requests ?? {}).map(([id, request]) =>
                [id, { ...request, completedAt: Date.now(), status: 'canceled' as const }])) }
        }));
        // 空会话的首次订阅保留完整响应，以兼容原生历史源文件的初始化。
        if (subscribe) {
            await this.host.beforeSubscribe?.(threadId);
            response = record(await this.client.request('thread/resume', { threadId }));
        }
        this.acceptSettings(response); this.acceptSettings(this.host.settingsFor(threadId) ?? {});
        await this.captureLegacyTurns();
        if (!this.host.attached) await this.projectHistory(this.projection, response.thread);
        await this.refresh(verified?.get(threadId)); await this.refreshChildren(this.desktopState !== 'view', verified);
    }
    /**
     * The pre-shared launcher stored its rows without stable replay ids, so
     * replaying those turns would insert them a second time (#2086). Record
     * once which turns already exist; the projection never replays them.
     */
    private async captureLegacyTurns(): Promise<void> {
        const legacy = this.session.getMetadata()?.codexLegacyTurns;
        if (!legacy || legacy[this.threadId]) return;
        const turnIds = async (id: string) => {
            const turns = (await this.readThread(id, true)).turns;
            return (Array.isArray(turns) ? turns : []).map(turn => string(record(turn).id)).filter(id => id !== undefined);
        };
        const captured: Record<string, string[]> = { [this.threadId]: await turnIds(this.threadId) };
        await this.discoverChildren();
        for (const id of this.children.keys()) {
            // Retry a transient failure. A child still unreadable keeps full stable-id replay:
            // it may duplicate its legacy rows once, but never hides its later turns.
            captured[id] = await withRetry(() => turnIds(id), { maxAttempts: 3, minDelay: 200 }).catch(error => {
                logger.warn('[Codex shared] legacy child history unreadable; it will be replayed in full', { id, error });
                return [];
            });
        }
        this.session.updateMetadata(metadata => ({ ...metadata, codexLegacyTurns: captured }));
        // Input opens after bind. A turn started before this is durable would be captured as stored on the next start.
        if (!await this.session.flushMetadata()) throw new Error('Cannot persist the legacy Codex history boundary');
    }
    async activate(options: SharedLaunchOptions = {}): Promise<void> {
        // Restored input cannot run before the cold-resume settings are applied.
        if (!this.host.attached) await this.initialSettings(options);
        if (this.stopping) throw new Error('Codex execution is stopping');
        this.registerControls(); this.ready();
        this.heartbeat = setInterval(() => this.alive(), SESSION_KEEP_ALIVE_INTERVAL_MS); this.alive(); this.session.emitSessionReady();
    }
    private publishSteering(): void {
        this.publishCompaction();
        const connected = !this.stopping && !this.closed && !this.reconnecting && this.client.isInitialized();
        const turnId = (connected && this.currentTurn) || null;
        if (this.publishedActiveTurnId === turnId) return;
        this.publishedActiveTurnId = turnId;
        this.session.updateAgentState(state => ({ ...state, steeringActive: turnId !== null, codexActiveTurnId: turnId }));
    }
    private publishCompaction(): void {
        const active = this.compactingTurn && this.compactingTurn === this.currentTurn
            && !this.closed && !this.stopping && !this.reconnecting && this.client.isInitialized();
        const ids = active ? [...this.dequeuedInputs].filter(id => this.queue?.state(id) === 'unknown').sort() : [];
        const key = JSON.stringify(ids);
        if (key === this.publishedCompactionIds) return;
        this.publishedCompactionIds = key;
        this.session.updateAgentState(state => ({ ...state, codexCompactionPendingMessageIds: ids }));
    }
    private alive(): void {
        this.publishSteering();
        this.publishPlan();
        if (!this.closed) this.session.keepAlive(Boolean(this.currentTurn), undefined, this.desktopPreview ?? this.settings);
    }
    private availablePlanId(): string | null {
        if (this.currentTurn || this.latestTurn?.status !== 'completed' || this.settings.collaborationMode !== 'plan'
            || this.stopping || this.closed || this.reconnecting || this.submittingPlan || !this.client.isInitialized()) return null;
        const id = this.latestTurn.planId;
        // An uncertain/accepted submission must never become a fresh Execute button after reconnect.
        return id && !this.queue?.owns(planImplementationMessageId(id)) ? id : null;
    }
    private publishPlan(): void {
        const id = this.availablePlanId();
        if (id === this.publishedPlanId) return;
        this.publishedPlanId = id;
        this.session.updateAgentState(state => ({ ...state, codexPlanProposalId: id }));
    }
    acceptSettings(value: Record<string, unknown>): void {
        if (typeof value.model !== 'string') return;
        this.desktopPreview = undefined;
        this.settingsRevision++;
        if ('collaborationMode' in value && 'sandboxPolicy' in value) this.settingsNotification = value;
        this.settingsNative = { ...this.settingsNative, ...value };
        // Resume and settings/updated use different names for the same fields.
        if ('reasoningEffort' in value && !('effort' in value)) this.settingsNative.effort = value.reasoningEffort;
        if ('sandbox' in value && !('sandboxPolicy' in value)) this.settingsNative.sandboxPolicy = value.sandbox;
        const sandbox = record(value.sandboxPolicy ?? value.sandbox).type;
        this.settings = { ...this.settings, model: value.model,
            modelReasoningEffort: string(value.effort ?? value.reasoningEffort) ?? null,
            ...(sandbox ? { permissionMode: sandbox === 'dangerFullAccess' ? 'yolo' : sandbox === 'readOnly' ? 'read-only'
                : this.settingsNative.approvalsReviewer === 'auto_review' ? 'autoReview' : 'default' } : {}),
            ...('serviceTier' in value ? { serviceTier: this.host.windowsDesktop
                ? windowsServiceTier(value.serviceTier)
                : value.serviceTier === 'priority' ? 'fast' : value.serviceTier == null ? null : 'standard' } : {}),
            ...('collaborationMode' in value ? { collaborationMode: record(value.collaborationMode).mode === 'plan' ? 'plan' as const : 'default' as const } : {})
        };
        for (const listener of this.settingsListeners) listener();
        this.publishPlan();
    }
    private async notification(method: string, params: unknown, modelAtReceipt?: string, receivedAt = Date.now()): Promise<void> {
        // Native broadcasts can arrive while bind() is loading the local
        // ledger, before a projection exists. bind's full read reconciles them.
        if (!this.threadId || !this.projection || this.closed || this.host.attached && this.stopping) return;
        const p = record(params);
        if (method === 'thread/started') {
            const thread = record(p.thread); const id = string(thread.id);
            if (id) this.ancestry.set(id, string(thread.parentThreadId) ?? null);
        }
        const eventThread = string(p.threadId) ?? string(record(p.thread).id);
        if (this.host.attached && ['thread/reverted', 'thread/rolledBack'].includes(method)
            && eventThread && await this.ownsThread(eventThread)) { this.invalidateHistory(); return; }
        if (eventThread && eventThread !== this.threadId) {
            if (!await this.ownsThread(eventThread)) return;
            if (method === 'turn/started' || method === 'turn/completed') this.asyncQuestions.observeTurn(eventThread, p.turn);
            let projection = this.children.get(eventThread);
            if (!projection) {
                projection = new SharedCodexProjection(this.session, eventThread, async () => {}, this.threadId,
                    async () => record(await this.client.request('thread/read', { threadId: eventThread, includeTurns: false })).thread,
                    (threadId, item, turnId, replay) => this.asyncQuestions.observeItem(threadId, item, turnId, replay));
                this.children.set(eventThread, projection);
            }
            if (this.host.attached && ['turn/started', 'turn/completed'].includes(method)) {
                // This snapshot may already contain later turns. Backfill
                // traces only; queued notifications own lifecycle ordering.
                await this.projectHistory(projection, await this.readThread(eventThread), false);
            }
            await projection.notification(method, params); return;
        }
        if (method === 'turn/started' || method === 'turn/completed') this.asyncQuestions.observeTurn(this.threadId, p.turn);
        if (method === 'turn/completed') this.session.sendSessionEvent({ type: 'ready' });
        if (method === 'thread/name/updated' && (typeof p.threadName === 'string' || p.threadName === null)) {
            const name = p.threadName ?? undefined; this.session.updateMetadata(metadata => ({ ...metadata, name }));
        }
        if (method === 'thread/archived') { await this.host.end(this, false, 'archived'); return; }
        if (this.host.attached && ['thread/closed', 'thread/deleted'].includes(method)) {
            this.stopAccepting(); await this.host.end(this, false, 'unavailable'); return;
        }
        // Process these in notification order: queue removal can precede turn/started.
        // Older unknown input must not acquire a later turn's compaction status.
        if (method === 'turn/started') {
            const id = string(record(p.turn).id);
            if (this.deliveryTurn && this.deliveryTurn !== id) this.dequeuedInputs.clear();
            this.deliveryTurn = id;
            this.compactingTurn = undefined;
        }
        if (method === 'turn/completed' && record(p.turn).id === this.deliveryTurn) {
            this.dequeuedInputs.clear(); this.deliveryTurn = undefined; this.compactingTurn = undefined;
        }
        if (p.turnId === this.currentTurn && record(p.item).type === 'contextCompaction') {
            if (method === 'item/started') this.compactingTurn = string(p.turnId);
            if (method === 'item/completed') { this.compactingTurn = undefined; this.dequeuedInputs.clear(); }
        }
        if (method === 'thread/queue/changed') {
            for (const id of await this.queue.reconcile()) this.dequeuedInputs.add(id);
        }
        if (this.host.attached && method === 'turn/started' && !this.stopping) await this.refresh();
        await this.projection.notification(method, params, modelAtReceipt, receivedAt);
        if (method === 'item/completed' && (record(p.item).delivery === 'async'
            || (record(p.item).type === 'userMessage' && this.queue.hasAnswers))) await this.desktopAnswers?.sync();
        if (this.host.attached && method === 'turn/completed' && !this.stopping) await this.refresh();
        this.publishCompaction(); this.alive();
    }
    private invalidateHistory(): void {
        this.stopAccepting();
        this.session.updateMetadata(metadata => ({ ...metadata, conversationHistoryDiverged: true,
            ...(this.desktopState ? { codexDesktopHistoryBlocked: true as const } : {}),
            codexRuntime: this.desktopState ? metadata.codexRuntime : { kind: 'attached', bindingId: metadata.codexRuntime?.bindingId ?? this.session.sessionId, state: 'history-changed' } }));
        this.notice('Native history changed outside HAPI. This view is frozen; use hapi attach --new-view for a fresh projection.');
        void this.host.end(this, false, 'history-changed').catch(error => logger.debug('[Codex attached] history change', error));
    }
    private failAttached(): void {
        if (!this.host.attached || this.stopping) return;
        this.stopAccepting();
        void this.host.end(this, false, 'unavailable').catch(error => logger.debug('[Codex attached] validation failed', error));
    }
    private lazyHistory(): boolean {
        if (this.host.attached || !this.threadId) return false;
        const configured = (process.env.HAPI_CODEX_LAZY_HISTORY_IDS ?? '').trim();
        return configured === '*' || configured.split(',').some(id => id.trim() === this.threadId);
    }
    async readThread(threadId = this.threadId, fullHistory = false): Promise<Record<string, unknown>> {
        return readNativeHistory(this.client, threadId, this.lazyHistory() && !fullHistory && threadId === this.threadId);
    }
    private async initialHistory(threadId: string, verified?: Snapshot): Promise<Snapshot> {
        if (!verified) return this.readThread(threadId);
        // Proof and activation share a worker. Discard the snapshot on any change
        // to the preview or to ownership. Later controls always read fresh data.
        const head = record(record(await this.client.request('thread/read', { threadId, includeTurns: false })).thread);
        if (head.id !== threadId || verified.id !== threadId || head.cwd !== verified.cwd || head.archived || head.archivedAt
            || head.parentThreadId !== verified.parentThreadId) throw new Error('Desktop identity changed during verification');
        if (this.desktopState === 'view' && typeof head.updatedAt === 'number' && head.updatedAt === verified.updatedAt
            && head.preview === verified.preview && record(head.status).type === record(verified.status).type) return verified;
        return readNativeHistory(this.client, threadId, false, head);
    }
    refresh(verified?: Snapshot): Promise<void> {
        return this.refreshing ??= this.refreshNow(verified).catch(error => { this.failAttached(); throw error; })
            .finally(() => { this.refreshing = undefined; });
    }
    private async refreshNow(verified?: Snapshot): Promise<void> {
        if (!this.threadId || this.closed || !this.client.isInitialized()) return;
        const revision = this.turnRevision;
        const settingsRevision = this.settingsRevision;
        const thread = await this.initialHistory(this.threadId, verified);
        const turns = Array.isArray(thread.turns) ? thread.turns.map(record) : [];
        if (revision === this.turnRevision) {
            this.currentTurn = string(turns.find(turn => turn.status === 'inProgress')?.id);
            this.interrupted = turns.at(-1)?.status === 'interrupted';
            const last = turns.at(-1);
            const id = string(last?.id);
            this.latestTurn = id && last ? { id, status: string(last.status) ?? 'unknown', planId: planProposalForTurn(this.threadId, last) } : undefined;
        }
        const canForkLatest = !this.host.attached && (turns.some(turn => turn.status === 'completed')
            || (this.lazyHistory() && this.session.getMetadata()?.capabilities?.conversationHistory?.forkLatestCompleted === true));
        // Starting a later turn does not invalidate completed-history evidence.
        // Only a stale demotion must defer to newer completion notifications.
        if ((canForkLatest || revision === this.turnRevision)
            && this.session.getMetadata()?.capabilities?.conversationHistory?.forkLatestCompleted !== canForkLatest) {
            this.session.updateMetadata(metadata => !canForkLatest && revision !== this.turnRevision ? metadata : ({
                ...metadata, capabilities: { ...metadata.capabilities,
                    conversationHistory: { ...metadata.capabilities?.conversationHistory, forkLatestCompleted: canForkLatest } }
            }));
        }
        await this.projectHistory(this.projection, thread, true, revision);
        await this.queue.reconcile();
        // A restarted Windows reader starts in view. Restore observation of an
        // acknowledged mobile input without adding it again or acquiring on bind.
        if (this.host.windowsDesktop && this.desktopState === 'view' && this.queue.hasQueuedMobile) {
            this.desktopState = 'queue';
            this.publishDesktopMode();
        }
        this.observeDesktopModel(thread, settingsRevision);
        this.alive();
        await this.desktopAnswers?.sync();
        if (this.windowsAnswerReceived) await this.restoreWindowsView(thread, revision);
        if (typeof thread.updatedAt === 'number') this.lastNativeUpdate = thread.updatedAt;
        // A second write may share the timestamp. Recheck once after the native second ends.
        this.verifySameSecond = this.lastNativeUpdate === Math.floor(Date.now() / 1000);
    }
    // An external Windows writer can consume the answer without HAPI ever
    // owning the thread. Return the reader to view only after a native receipt
    // and a settled turn. Do not resume, interrupt or close the owning process.
    private async restoreWindowsView(thread: Record<string, unknown>, revision: number): Promise<void> {
        const work = this.work;
        // Retired intents remain for late receipts, but only live answers
        // and actual native queue entries can keep the reader in queue mode.
        const settled = () => this.desktopState === 'queue' && this.work === work && revision === this.turnRevision
            && !this.closed && !this.stopping && !this.reconnecting && !this.currentTurn
            && this.latestTurn?.status === 'completed' && !this.queue.hasAnswers && !this.queue.hasUnsettled
            && !this.asyncQuestions.hasPending && !this.permissions.hasPending && !this.controls.size;
        if (!settled() || record(thread.status).type === 'active'
            || (Array.isArray(thread.backgroundTasks) && thread.backgroundTasks.length)) return;
        if ((await this.queue.list()).length || !settled()) return;
        this.windowsAnswerReceived = false;
        this.desktopState = 'view';
        this.publishDesktopMode();
    }
    private async discoverChildren(): Promise<void> {
        let cursor: string | undefined;
        do {
            const page = record(await this.client.request('thread/list', { ancestorThreadId: this.threadId, cursor,
                sourceKinds: ['subAgent', 'subAgentReview', 'subAgentCompact', 'subAgentThreadSpawn', 'subAgentOther'] }));
            for (const value of Array.isArray(page.data) ? page.data : []) {
                const thread = record(value); const id = string(thread.id);
                if (id && id !== this.threadId) this.ancestry.set(id, string(thread.parentThreadId) ?? null);
                if (id && id !== this.threadId && await this.ownsThread(id) && !this.children.has(id)) {
                    this.children.set(id, new SharedCodexProjection(this.session, id, async () => {}, this.threadId, undefined,
                        (threadId, item, turnId, replay) => this.asyncQuestions.observeItem(threadId, item, turnId, replay), this.host.desktopReplayIds));
                }
            }
            cursor = string(page.nextCursor);
        } while (cursor);
    }
    private async refreshChildren(subscribe: boolean, verified?: Map<string, Snapshot>): Promise<void> {
        // 历史回放可省略，子代理发现与实时订阅仍需在重连后恢复。
        const replayHistory = !this.lazyHistory();
        await this.discoverChildren();
        const loaded = new Set<string>(); let cursor: string | undefined;
        if (subscribe && this.children.size) do {
            const page = record(await this.client.request('thread/loaded/list', { cursor }));
            for (const id of Array.isArray(page.data) ? page.data : []) if (typeof id === 'string') loaded.add(id);
            cursor = string(page.nextCursor);
        } while (cursor);
        for (const [id, projection] of this.children) {
            // Replaying a completed/unloaded child must not start its engine.
            try {
                if (subscribe && !this.host.windowsDesktop && loaded.has(id)) {
                    await this.host.beforeSubscribe?.(id);
                    await this.client.request('thread/resume', { threadId: id, excludeTurns: true });
                }
                if (replayHistory) {
                    projection.reset(); await this.projectHistory(projection, await this.initialHistory(id, verified?.get(id)));
                }
            } catch (error) {
                if (this.host.attached) throw error;
                logger.debug('[Codex shared] child history unavailable', { id, error });
            }
        }
    }
    nativeQueueDeleted(nativeId: string): Promise<void> { return this.queue.deleted(nativeId); }
    async nativeQueueMutation(method: string, params: unknown): Promise<unknown> {
        await this.bound;
        if (this.closed || this.stopping) throw new Error('Codex execution is stopping');
        return this.queue.nativeMutation(method, record(params));
    }
    replaySettings(): Array<{ method: string; params: unknown }> {
        return this.settingsNotification ? [{ method: 'thread/settings/updated', params: {
            threadId: this.threadId, threadSettings: this.settingsNotification
        } }] : [];
    }
    private async reconnect(): Promise<void> {
        if (this.closed || this.stopping || this.reconnecting || !this.threadId) return;
        this.reconnecting = true;
        this.dequeuedInputs.clear(); this.deliveryTurn = undefined; this.compactingTurn = undefined;
        this.publishSteering(); this.publishPlan(); this.permissions.close();
        try {
            while (!this.closed && !this.stopping) {
                try {
                    await initializeSharedClient(this.client);
                    if (this.stopping) return;
                    this.registerPermissionHandlers(`${this.host.generation}:${randomUUID()}`);
                    const settingsRevision = this.settingsRevision;
                    const response = record(await this.client.request('thread/resume', { threadId: this.threadId, excludeTurns: true }));
                    const observedSettings = this.settingsRevision !== settingsRevision;
                    this.acceptSettings(response);
                    if (!observedSettings) this.acceptSettings(this.host.settingsFor(this.threadId) ?? {});
                    this.projection.reset(); await this.refresh(); this.queue.replay(); await this.refreshChildren(true);
                    return;
                } catch (error) {
                    this.permissions.close();
                    logger.debug('[Codex shared] reconnect', error); await new Promise(resolve => setTimeout(resolve, 1_000));
                }
            }
        } finally { this.reconnecting = false; this.publishSteering(); this.publishPlan(); }
    }
    private async requireWindowsFast(model: unknown): Promise<void> {
        // Some native versions acknowledge priority even on an unsupported
        // model, then omit it from the actual request. Check the current account.
        if (typeof model !== 'string' || !model.trim()) {
            throw new SessionControlError('settings_unconfirmed', 'Codex has not confirmed the selected model.');
        }
        const cursors = new Set<string>();
        let cursor: string | undefined;
        do {
            const page = await this.client.listModels({ cursor, includeHidden: true });
            const selected = page.data?.find(item => item.model === model || item.id === model);
            if (selected?.serviceTiers?.some(tier => tier.id === 'priority')) return;
            if (selected || !page.nextCursor || cursors.has(page.nextCursor)) break;
            cursor = page.nextCursor;
            cursors.add(cursor);
        } while (cursor);
        throw new SessionControlError('operation_rejected', 'The Windows model does not advertise Fast mode.');
    }

    async applySettings(raw: unknown): Promise<{ applied: RuntimeSettings }> {
        const config = SettingsSchema.parse(raw);
        if (Object.keys(config).length === 0) return { applied: this.settings };
        await this.prepareDesktopSettings(!!config.collaborationMode && Object.keys(config).length === 1);
        if (config.collaborationMode && !(config.model ?? this.settings.model)) {
            throw new SessionControlError('settings_unconfirmed', 'Codex has not reported the current model. Reconnect before changing modes.');
        }
        if (typeof config.modelReasoningEffort === 'string') config.modelReasoningEffort = parseReasoningEffortValue(config.modelReasoningEffort);
        if (config.modelReasoningEffort === null) {
            // Native public null means "leave effort alone", not reset. Resolve
            // the selected model's real default instead of publishing a false reset.
            let cursor: string | undefined;
            do {
                const page = await this.client.listModels({ cursor, includeHidden: true });
                const model = page.data?.find(model => (model.model ?? model.id) === (config.model ?? this.settingsNative.model));
                if (model?.defaultReasoningEffort) { config.modelReasoningEffort = model.defaultReasoningEffort; break; }
                cursor = page.nextCursor ?? undefined;
            } while (cursor);
            if (config.modelReasoningEffort === null) throw new Error('Codex did not report a default reasoning effort; choose an explicit effort');
        }
        if (this.host.windowsDesktop && config.serviceTier === 'fast') {
            const model = config.model ?? this.settings.model;
            await this.requireWindowsFast(model);
            if (!config.model && this.settings.model !== model) {
                throw new SessionControlError('settings_unconfirmed', 'The Windows model changed during verification.');
            }
        }
        const revision = this.settingsRevision;
        const params = { threadId: this.threadId,
            ...(config.model ? { model: config.model } : {}),
            ...(config.personality ? { personality: config.personality } : {}),
            ...(config.modelReasoningEffort !== undefined ? { effort: config.modelReasoningEffort } : {}),
            ...(config.serviceTier !== undefined ? { serviceTier: config.serviceTier === 'fast' ? 'priority' : null } : {}),
            ...(config.permissionMode ? nativePermissionSettings(config.permissionMode) : {}),
            ...(config.collaborationMode ? { collaborationMode: { mode: config.collaborationMode, settings: {
                model: config.model ?? this.settings.model, reasoning_effort: config.modelReasoningEffort ?? this.settings.modelReasoningEffort,
                developer_instructions: null
            } } } : {})
        };
        // Codex acknowledges a no-op without emitting a new revision. A null
        // resume tier alone does not prove an explicit Standard selection.
        if (this.settingsRevision > 0 && settingsMatch(this.settingsNative, params)
            && !(config.serviceTier === 'standard' && this.settings.serviceTier == null)) {
            this.alive();
            return { applied: this.settings };
        }
        let changed!: () => void;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const accepted = new Promise<void>((resolve, reject) => {
            changed = () => { if (this.settingsRevision > revision && settingsMatch(this.settingsNative, params)) resolve(); };
            this.settingsListeners.add(changed);
            timer = setTimeout(() => reject(new SessionControlError('settings_unconfirmed', 'Native settings update is not confirmed; reconnect before retrying')), 15_000);
        });
        void accepted.catch(() => {});
        try {
            try {
                await this.client.request('thread/settings/update', params);
            } catch (error) {
                if (isIndeterminateError(error)) {
                    throw new SessionControlError('settings_unconfirmed', 'Codex did not confirm the settings update. Reconnect and check the current settings.');
                }
                throw error;
            }
            // The RPC only acknowledges queueing the settings operation. The
            // native notification, not our submitted candidate, establishes state.
            await accepted;
            return { applied: this.settings };
        } finally {
            clearTimeout(timer);
            this.settingsListeners.delete(changed);
            // If a notification showed a different effective value, publish it
            // as well so a rejected mutation can refresh to the native state.
            if (this.settingsRevision > revision) this.alive();
        }
    }
    async initialSettings(options: SharedLaunchOptions): Promise<void> {
        const mode = options.collaborationMode;
        const nativeMode = record(this.settingsNative.collaborationMode).mode;
        // Codex may acknowledge a no-op without broadcasting a settings update.
        if (mode && mode !== nativeMode) await this.applySettings({ collaborationMode: mode });
    }
    private async implementPlan(planId: string): Promise<ImplementCodexPlanResult> {
        const unavailable = (): ImplementCodexPlanResult => ({ ok: false, code: 'unavailable', error: 'Codex is disconnected or stopping. Reconnect before implementing the plan.' });
        const stale = (): ImplementCodexPlanResult => ({ ok: false, code: 'stale_plan', error: 'This plan is no longer actionable. Refresh the conversation.' });
        const localId = planImplementationMessageId(planId);
        if (this.closed || this.stopping || this.reconnecting || !this.client.isInitialized()) return unavailable();
        try {
            // A reconnect snapshot may have started before this action arrived.
            await this.refreshing;
            await this.refresh();
            const prior = this.queue.state(localId);
            if (prior === 'queued' || prior === 'consumed') return { ok: true };
            if (prior) return { ok: false, code: 'indeterminate', error: 'This implementation was already submitted. Check the queue and conversation before sending again.' };
            const before = await this.queue.list();
            if (this.availablePlanId() !== planId || before.length) return stale();
            const revision = this.turnRevision;
            this.submittingPlan = true; this.publishPlan();
            await this.applySettings({ collaborationMode: 'default' });
            const queued = await this.queue.list();
            if (this.closed || this.stopping || this.reconnecting || !this.client.isInitialized()) return unavailable();
            if (this.turnRevision !== revision || this.currentTurn || this.latestTurn?.planId !== planId
                || this.settings.collaborationMode !== 'default' || queued.length) return stale();
            await this.queue.enqueue(localId, buildUserInputFromMessage('Implement the plan.'));
            this.holdingForInput = false;
            return { ok: true };
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            return { ok: false, code: isIndeterminateError(error) || this.queue.state(localId) === 'unknown' ? 'indeterminate' : 'failed',
                error: `Plan implementation was not confirmed: ${detail}. Check the mode, queue and conversation before retrying.` };
        } finally { this.submittingPlan = false; this.publishPlan(); }
    }
    private async interruptActiveTurn(expectedTurnId?: string): Promise<void> {
        if (this.interruptInFlight) {
            throw new SessionControlError('operation_unconfirmed', 'An interrupt is already in progress.');
        }
        this.interruptInFlight = true;
        // Pin an observed target before waiting for input, handoff or history I/O.
        const target = expectedTurnId ?? this.currentTurn;
        const deadline = performance.now() + 20_000;
        const checkConnection = () => {
            if (this.stopping || this.closed || this.reconnecting || !this.client.isInitialized() || performance.now() >= deadline) {
                throw new SessionControlError('operation_unconfirmed', 'The Codex connection could not confirm the interrupt.');
            }
        };
        const needsControl = () => this.desktopState === 'view' || this.desktopState === 'queue';
        let dispatchedTurnId: string | undefined;
        const interrupt = async () => {
            checkConnection();
            if (needsControl()) {
                await this.resumeDesktopThread();
                this.publishDesktopMode();
            }
            if (this.host.attached || !this.currentTurn) await this.refresh();
            checkConnection();

            const turnId = this.currentTurn;
            if (!turnId || (target && target !== turnId)) {
                throw new SessionControlError('turn_not_active', 'The requested Codex turn is no longer active.');
            }
            if (this.lastAcknowledgedInterrupt === turnId) return;
            dispatchedTurnId = turnId;
            await this.client.request('turn/interrupt', { threadId: this.threadId, turnId });
            this.lastAcknowledgedInterrupt = turnId;
        };
        try {
            if (needsControl()) {
                // A resume races with message delivery and settings on this connection.
                const work = this.work.catch(() => {}).then(interrupt);
                this.work = work;
                await work;
            } else {
                await interrupt();
            }
        } catch (error) {
            if (isIndeterminateError(error) || (error instanceof Error && /^thread (?:not found\b|.*\bnot loaded\b)/i.test(error.message))) {
                throw new SessionControlError('operation_unconfirmed', 'Codex did not confirm the interrupt. Check the current turn before retrying.');
            }
            if (error instanceof Error && error.message.includes('already has an active writer')) {
                if (needsControl() || this.desktopState === 'background') {
                    this.desktopState = 'queue';
                    this.publishDesktopMode();
                }
                throw new SessionControlError('desktop_control_unavailable', this.host.windowsDesktop
                    ? 'Stop this turn on the Windows computer.' : 'Stop this turn on the Mac that controls it.');
            }
            if (dispatchedTurnId && this.currentTurn !== dispatchedTurnId && this.client.isInitialized()) {
                throw new SessionControlError('turn_not_active', 'The requested Codex turn is no longer active.');
            }
            throw error;
        } finally {
            this.interruptInFlight = false;
        }
    }

    private registerControls(): void {
        const rpc = { registerHandler: (method: string, handler: (raw: unknown) => Promise<unknown>) => {
            this.session.rpcHandlerManager.registerHandler(method, async (raw: unknown) => {
                if (this.stopping) throw new Error('Codex execution is stopping; resume when inactive');
                if (this.host.attached && ([RPC_METHODS.ClearConversation, RPC_METHODS.ForkConversation, RPC_METHODS.RewindConversation] as string[]).includes(method)) {
                    throw new Error('Create/fork/revert this external thread in its owning desktop; HAPI only attaches');
                }
                // AnswerDesktopQuestion validates a fresh snapshot under the queue lock.
                if (this.host.attached && method !== RPC_METHODS.KillSession && method !== RPC_METHODS.Abort
                    && method !== RPC_METHODS.AnswerDesktopQuestion) {
                    await this.refresh();
                    if (this.stopping) throw new Error('Codex execution is stopping');
                }
                const pending = handler(raw); this.controls.add(pending);
                try { return await pending; } finally { this.controls.delete(pending); }
            });
        } };
        rpc.registerHandler(RPC_METHODS.ListCodexModels, async raw => {
            const models = []; let cursor: string | undefined;
            do {
                const response = await this.client.listModels({ includeHidden: record(raw).includeHidden === true, cursor });
                models.push(...(response.data ?? []).map(normalizeCodexModel).filter(model => model !== null)); cursor = response.nextCursor ?? undefined;
            } while (cursor);
            return { success: true, models };
        });
        rpc.registerHandler(RPC_METHODS.Switch, async () => { throw new Error('control_mode_not_applicable'); });
        rpc.registerHandler(RPC_METHODS.HandoffLocal, async () => { throw new Error('control_mode_not_applicable'); });
        rpc.registerHandler(RPC_METHODS.Abort, async raw => {
            const { expectedTurnId } = AbortSessionRequestSchema.parse(raw ?? {});
            await this.interruptActiveTurn(expectedTurnId);
            return { ok: true };
        });
        rpc.registerHandler(RPC_METHODS.KillSession, async () => { await this.host.end(this); return { success: true }; });
        // #1911 C2 / AC6: Codex owns KillSession here and never calls
        // registerKillSessionHandler — still must EXIT on hub-archived metadata
        // (KillSession unreachable / map-miss). Latch covers bootstrap write
        // before bind/activate registers controls; B2 refuses tree-kill of the
        // shared wrapper so this subscribe is load-bearing.
        const exitFromHubArchive = () => {
            void this.host.end(this).catch(error => logger.debug('[CODEX] hub-archived end failed:', error));
        };
        if (this.session.hubArchived) {
            exitFromHubArchive();
        }
        this.session.on('hub-archived', exitFromHubArchive);
        if (this.desktopState) {
            rpc.registerHandler(RPC_METHODS.AnswerDesktopQuestion, raw => this.serializeSettings(async () => {
                if (!this.desktopAnswers) this.permissionThreadUnavailable(this.threadId);
                try {
                    const result = await this.desktopAnswers.submit(raw);
                    if (this.queue.hasAnswers && this.desktopState === 'view') {
                        this.desktopState = 'queue';
                        this.publishDesktopMode();
                    }
                    // Connected owners usually send item events immediately. Recheck
                    // once in case a lost event would leave a card stuck on sending.
                    if (this.queue.hasAnswers && (this.desktopState === 'background' || this.desktopState === 'desktop')) {
                        clearTimeout(this.answerCheck);
                        this.answerCheck = setTimeout(() => {
                            if (this.queue.hasAnswers && !this.stopping && !this.closed) {
                                void this.refresh().catch(() => {});
                            }
                        }, 8_100);
                        this.answerCheck.unref?.();
                    }
                    return result;
                } catch (error) {
                    this.permissionFailure(this.threadId, error);
                }
            }, 'answer'));
            this.session.rpcHandlerManager.registerHandler(RPC_METHODS.WatchCodexDesktop, async () => {
                if (this.stopping || this.closed) throw new Error('Desktop session is closing');
                this.lastViewed = Date.now();
                return true;
            });
            rpc.registerHandler(RPC_METHODS.CheckCodexDesktopPermission, raw => this.serializeSettings(async () => {
                const { permissionMode } = SettingsSchema.required({ permissionMode: true }).parse(raw);
                await this.prepareDesktopSettings();
                if (!this.settings.permissionMode) {
                    throw new SessionControlError('settings_unconfirmed', 'Codex has not confirmed the current permission.');
                }
                if (!settingsMatch(this.settingsNative, nativePermissionSettings(permissionMode))) {
                    this.alive();
                    throw new SessionControlError('desktop_permission_changed', 'Codex permissions changed. Select the desired permission before sending.');
                }
                return { permissionMode: this.settings.permissionMode };
            }));
        }
        rpc.registerHandler(RPC_METHODS.SetSessionConfig, raw => this.serializeSettings(() => this.applySettings(raw)));
        rpc.registerHandler(RPC_METHODS.ImplementCodexPlan, raw => {
            const { planId } = ImplementCodexPlanRequestSchema.parse(raw);
            const work = this.work.catch(() => {}).then(() => this.implementPlan(planId));
            this.work = work;
            return work;
        });
        rpc.registerHandler(RPC_METHODS.SteerQueuedMessage, async raw => {
            if (this.host.windowsDesktop && this.desktopState !== 'background') {
                return { steered: false, error: 'Windows controls this turn. The message remains queued.' };
            }
            const { localId } = z.object({ localId: z.string().min(1) }).parse(raw);
            const expectedTurnId = this.currentTurn;
            if (!expectedTurnId) return { steered: false, error: 'No active turn' };
            if (this.host.windowsDesktop && record(raw).expectedTurnId !== expectedTurnId) {
                return { steered: false, error: 'Turn changed. The message remains queued.' };
            }
            return this.queue.steer(localId, expectedTurnId);
        });
        rpc.registerHandler(RPC_METHODS.ClearConversation, async () => {
            const child = await this.newConversation(); return { sessionId: child.session.sessionId };
        });
        rpc.registerHandler(RPC_METHODS.ForkConversation, async raw => {
            const { messageLocalId, latestCompleted, lastTurnId } = z.object({ messageLocalId: z.string().optional(), latestCompleted: z.boolean().optional(),
                lastTurnId: z.string().optional() })
                .refine(value => !(value.messageLocalId && value.latestCompleted))
                .refine(value => !(value.messageLocalId && value.lastTurnId)).parse(raw);
            if (latestCompleted || lastTurnId) {
                const thread = await this.readThread(this.threadId, true);
                const turns = (Array.isArray(thread.turns) ? thread.turns : []).map(record);
                // An explicit inclusive native cutoff remains fixed even if the source advances.
                // Shared children hydrate directly from native fork history, never a moving Hub tail.
                const cutoff = lastTurnId ? this.verifyPinnedTurn(turns, lastTurnId) : latestCompletedForkCutoff(turns);
                const child = await this.host.create('thread/fork', { ...this.freshParams(), threadId: this.threadId,
                    lastTurnId: cutoff }, this);
                try {
                    const expected = turns.slice(0, turns.findIndex(turn => turn.id === cutoff) + 1).map(turn => string(turn.id));
                    const inherited = await child.readThread(child.threadId, true);
                    const actual = (Array.isArray(inherited.turns) ? inherited.turns : []).map(value => string(record(value).id));
                    if (actual.length !== expected.length || actual.some((id, index) => id !== expected[index])) {
                        throw new Error('Native fork history does not match the completed-turn cutoff');
                    }
                    await child.initialSettings({ collaborationMode: this.settings.collaborationMode });
                    return { nativeSessionId: child.threadId, sessionId: child.session.sessionId, completedTurnId: cutoff };
                } catch (error) {
                    await this.host.end(child).catch(cleanup => logger.debug('[Codex shared] invalid fork cleanup failed', cleanup));
                    throw error;
                }
            }
            if (this.currentTurn && !messageLocalId) throw new Error('Session is busy');
            const beforeTurnId = messageLocalId ? this.projection.turnFor(messageLocalId) : undefined;
            if (messageLocalId && !beforeTurnId) throw new Error('No native history point for this message');
            if (messageLocalId) {
                const thread = await this.assertBoundary(messageLocalId, beforeTurnId!);
                const turns = (Array.isArray(thread.turns) ? thread.turns : []).map(record);
                const index = turns.findIndex(turn => turn.id === beforeTurnId);
                if (index < 0 || turns.slice(0, index + 1).some(turn =>
                    !['completed', 'interrupted', 'failed'].includes(string(turn.status) ?? ''))) {
                    throw new Error('Historical fork requires a completed turn and history prefix');
                }
            }
            const child = await this.host.create('thread/fork', { ...this.freshParams(), threadId: this.threadId,
                ...(beforeTurnId ? { beforeTurnId } : {}) }, this);
            await child.initialSettings({ collaborationMode: this.settings.collaborationMode });
            return { nativeSessionId: child.threadId, sessionId: child.session.sessionId };
        });
        rpc.registerHandler(RPC_METHODS.RewindConversation, async () => {
            throw new Error('In-place rewind is not supported for concurrent Codex clients; fork at the message instead');
        });
        rpc.registerHandler(RPC_METHODS.PreviewForkBoundary, async raw => {
            const { mode, messageLocalId } = z.object({ mode: z.enum(['current', 'message', 'latestCompleted']),
                messageLocalId: z.string().optional() })
                .refine(value => (value.mode === 'message') === Boolean(value.messageLocalId)).parse(raw);
            if (mode === 'latestCompleted' || (mode === 'current' && this.currentTurn)) {
                const thread = await this.readThread(this.threadId, true);
                const turns = (Array.isArray(thread.turns) ? thread.turns : []).map(record);
                // A plain current fork cannot run mid-turn: the honest answer is
                // the last completed turn, which is also what a pinned fork uses.
                const cutoff = latestCompletedForkCutoff(turns);
                const index = turns.findIndex(turn => turn.id === cutoff);
                return { nativeTurnId: cutoff, ...this.firstExcludedUserLocalId(turns, index + 1) };
            }
            if (mode === 'current') {
                const thread = await this.readThread(this.threadId, true);
                const turns = (Array.isArray(thread.turns) ? thread.turns : []).map(record);
                if (!turns.length) return {};
                // Confirm pins this turn and re-verifies its prefix, so offer
                // the pin only when the confirm would accept it; a non-terminal
                // prefix would otherwise preview a 200 that confirm always
                // rejects. Without a valid pin both sides fall back to the
                // unpinned whole-history cut the preview already showed.
                const pinned = string(turns.at(-1)?.id);
                if (!pinned) return {};
                try {
                    this.verifyPinnedTurn(turns, pinned);
                } catch {
                    return {};
                }
                return { nativeTurnId: pinned };
            }
            const beforeTurnId = this.projection.turnFor(messageLocalId!);
            if (!beforeTurnId) throw new Error('No native history point for this message');
            // Mirror ForkConversation's admission rule on the assertBoundary
            // snapshot: a historical cut may not run through an unfinished
            // turn, so the preview refuses exactly what the confirm would.
            const boundaryThread = await this.assertBoundary(messageLocalId!, beforeTurnId);
            const boundaryTurns = (Array.isArray(boundaryThread.turns) ? boundaryThread.turns : []).map(record);
            const index = boundaryTurns.findIndex(turn => turn.id === beforeTurnId);
            if (index < 0) throw new Error('No native history point for this message');
            if (boundaryTurns.slice(0, index + 1).some(turn =>
                !['completed', 'interrupted', 'failed'].includes(string(turn.status) ?? ''))) {
                throw new Error('Historical fork requires a completed turn and history prefix');
            }
            const previous = index > 0 ? string(boundaryTurns[index - 1]?.id) : undefined;
            return { ...(previous ? { nativeTurnId: previous } : {}), cutBeforeLocalId: messageLocalId };
        });
    }
    /** Re-validate a preview-pinned turn before forking through it. */
    private verifyPinnedTurn(turns: Record<string, unknown>[], pinnedTurnId: string): string {
        const index = turns.findIndex(turn => turn.id === pinnedTurnId);
        if (index < 0) throw new Error('The pinned fork turn is no longer part of the native history');
        if (turns.slice(0, index + 1).some(turn => !['completed', 'interrupted', 'failed'].includes(string(turn.status) ?? ''))) {
            throw new Error('The pinned fork turn no longer has a completed native history prefix');
        }
        return pinnedTurnId;
    }
    /** First hub localId at/after `startIndex`, the excluded side of the cut. */
    private firstExcludedUserLocalId(turns: Record<string, unknown>[], startIndex: number): { cutBeforeLocalId?: string } {
        for (const turn of turns.slice(Math.max(startIndex, 0))) {
            const items = Array.isArray(turn.items) ? turn.items.map(record) : [];
            const first = items.find(item => item.type === 'userMessage');
            // Empty-text user messages never reach the hub transcript
            // (projection.ts), so naming one as the cut would make the hub
            // resolve a boundary row that does not exist.
            if (!first || !userMessageDisplayText(first)) continue;
            const id = string(first.clientId ?? first.clientUserMessageId) ?? (first.id ? `codex:${this.threadId}:user:${string(first.id)}` : undefined);
            // A batch submission's native client id is a synthetic
            // hapi-batch-* alias while the hub rows are keyed by the original
            // member ids, so resolve the same accepted boundary assertBoundary
            // does. An unproven batch version cannot name a hub row: fall back
            // to the caller's missing-cut behavior instead of the alias.
            const boundaryId = id ? this.queue.originalBoundaryId(id, first.content) : undefined;
            if (boundaryId) return { cutBeforeLocalId: boundaryId };
            return {};
        }
        return {};
    }
    private async assertBoundary(localId: string, turnId: string): Promise<Record<string, unknown>> {
        const thread = await this.readThread(this.threadId, true);
        const turn = (Array.isArray(thread.turns) ? thread.turns.map(record) : []).find(turn => turn.id === turnId);
        const first = (Array.isArray(turn?.items) ? turn.items.map(record) : []).find(item => item.type === 'userMessage');
        const firstId = string(first?.clientId ?? first?.clientUserMessageId) ?? (first?.id ? `codex:${this.threadId}:user:${first.id}` : undefined);
        const boundaryId = firstId ? this.queue.originalBoundaryId(firstId, first?.content) : undefined;
        if (boundaryId !== localId) throw new Error('Cannot cut inside a steered native turn. Select its first message.');
        return thread;
    }
    freshParams(): Record<string, unknown> {
        const sandbox = inheritedSandbox(this.settingsNative);
        return { ...sandbox, cwd: this.settingsNative.cwd ?? this.bootstrap.workingDirectory, model: this.settingsNative.model, modelProvider: this.settingsNative.modelProvider,
            approvalPolicy: this.settingsNative.approvalPolicy, serviceTier: this.settingsNative.serviceTier,
            approvalsReviewer: this.settingsNative.approvalsReviewer, personality: this.settingsNative.personality,
            developerInstructions: getCodexSystemPrompt(),
            config: { ...record(sandbox.config), model_reasoning_effort: this.settings.modelReasoningEffort ?? undefined } };
    }
    private notice(message: string): void { this.session.sendSessionEvent({ type: 'message', message }); }
    private async newConversation(): Promise<SharedCodexRoot> {
        if (this.host.attached) throw new Error('Create new conversations in the owning desktop, then attach them explicitly');
        const child = await this.host.create('thread/start', this.freshParams());
        await child.initialSettings({ collaborationMode: this.settings.collaborationMode }); return child;
    }
    // Serialize external settings with input. Slash commands and plan execution
    // already run inside this.work and must never wait on themselves.
    private serializeSettings<T>(apply: () => Promise<T>, action: 'settings' | 'answer' = 'settings'): Promise<T> {
        const work = this.work.catch(() => {}).then(async () => {
            const result = await apply();
            // An accepted Windows answer is itself input. Keep the writer
            // until the native receipt and turn settle, not until the tab closes.
            if (this.host.windowsDesktop && action === 'answer') {
                this.holdingForInput = false;
                this.lastInput = Date.now();
            } else this.holdDesktopForInput();
            return result;
        });
        this.work = work;
        return work;
    }

    private async command(text: string): Promise<string | null> {
        const command = text.trim();
        if (command === '/clear' || command === '/new') {
            const child = await this.newConversation(); this.notice(`New conversation: /sessions/${child.session.sessionId}`); return null;
        }
        if (command === '/compact') { await this.client.request('thread/compact/start', { threadId: this.threadId }); return null; }
        if (command === '/exit') { this.notice(this.host.attached ? 'Use hapi detach to disconnect HAPI without stopping the external thread.'
            : '/exit closes a native terminal, not this Web view. Use End session to archive this conversation.'); return null; }
        if (!command.startsWith('/')) return text;
        const slash = resolveCodexSlashCommand(text, { commands: await listSlashCommands('codex', this.bootstrap.workingDirectory),
            permissionMode: this.settings.permissionMode === 'yolo' || this.settings.permissionMode === 'read-only' || this.settings.permissionMode === 'autoReview' ? this.settings.permissionMode : 'default',
            collaborationMode: this.settings.collaborationMode ?? 'default', model: this.settings.model ?? undefined,
            modelReasoningEffort: parseReasoningEffortValue(this.settings.modelReasoningEffort), serviceTier: this.settings.serviceTier });
        if (slash.kind === 'passthrough') return text;
        if (slash.kind === 'goal') {
            const params = { threadId: this.threadId };
            const goal = slash.action === 'set'
                ? record(record(await this.client.request('thread/goal/get', params)).goal) : null;
            if (goal?.status === 'complete') {
                await this.client.request('thread/goal/clear', params);
            }
            const response = slash.action === 'show' ? await this.client.request('thread/goal/get', params)
                : slash.action === 'clear' ? await this.client.request('thread/goal/clear', params)
                : await this.client.request('thread/goal/set', { ...params, ...(slash.action === 'set'
                    ? { objective: slash.objective, ...(goal?.status === 'complete' ? { status: 'active' } : {}) }
                    : { status: slash.action === 'pause' ? 'paused' : 'active' }) });
            this.notice(JSON.stringify(response)); return null;
        }
        if (slash.updates?.proactiveMultiAgent !== undefined) throw new Error('This Codex version uses Ultra reasoning effort instead of a multi-agent toggle');
        if (slash.updates?.model === null) throw new Error('Choose an explicit model in a shared thread');
        if (slash.updates) await this.applySettings(slash.updates);
        if (slash.message) this.notice(slash.message);
        return slash.kind === 'replace' ? slash.text : null;
    }
    stopAccepting(): void {
        clearTimeout(this.answerCheck);
        this.stopping = true; this.ready();
        this.publishSteering();
        this.publishPlan();
        this.session.onReconnect(null); this.client.setTransportAbandonedHandler(null);
    }
    async suspend(): Promise<void> {
        this.stopAccepting();
        await this.work.catch(() => {}); await Promise.allSettled([...this.controls]);
        await this.queue?.suspend();
        // Capture any dequeue/turn that won the race with native deletion.
        if (this.threadId && this.client.isInitialized()) await this.refresh();
    }
    close(archived: boolean): Promise<void> {
        return this.closing ??= (async () => {
            this.stopAccepting(); this.closed = true; clearInterval(this.heartbeat);
            this.permissions?.close(); this.asyncQuestions?.close();
            await this.client.disconnect(this.desktopState ? { gracefulTimeoutMs: 2000 } : undefined);
            if (this.host.attached) { await this.work.catch(() => {}); await Promise.allSettled([...this.controls]); }
            await this.notifications; await this.queue?.flush(); this.bridge?.server.stop();
            if (archived) this.session.updateMetadata(metadata => ({ ...metadata, lifecycleState: 'archived', lifecycleStateSince: Date.now() }));
            // Inactive is resumable; uploads referenced by pending input must survive.
            this.session.sendSessionDeath(undefined, { preserveUploads: !archived });
            await this.session.flush(); this.session.close();
        })();
    }
}

/** Resolve an inclusive immutable prefix from authoritative native history. */
export function latestCompletedForkCutoff(turns: Record<string, unknown>[]): string {
    const ids = turns.map(turn => string(turn.id));
    if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw new Error('Native turn history is ambiguous');
    let completed: string | undefined;
    for (const turn of turns) {
        if (turn.status === 'inProgress' || turn.status === 'in_progress') break;
        if (!['completed', 'interrupted', 'failed'].includes(string(turn.status) ?? '')) throw new Error('Native history prefix is not complete');
        if (turn.status === 'completed') completed = string(turn.id);
    }
    if (!completed) throw new Error('No completed turn is available to fork');
    return completed;
}
