import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApiSessionClient } from '@/api/apiSession';
import type { AgentState, Metadata } from '@/api/types';
import type { SessionBootstrapResult } from '@/agent/sessionFactory';
import { SharedCodexRoot, latestCompletedForkCutoff, type RootHost } from './root';
import { codexPlanProposalId } from './plan';
import { RPC_METHODS } from '@hapi/protocol/rpcMethods';
import { asyncQuestionReplies, asyncQuestionsForItem } from './asyncQuestions';
import { CodexAppServerClient } from '../codexAppServerClient';
import { buildHapiMcpBridge } from '../utils/buildHapiMcpBridge';

type NativeTurn = { id: string; status: string; items: unknown[] };
type NativeRequest = { id: string | number; method: string; params: unknown };

vi.mock('../codexAppServerClient', () => ({
    CodexAppServerClient: class {
        initialized = false;
        thread = { id: 'thread', turns: [] as NativeTurn[] };
        settings: Record<string, unknown> = { model: 'mock', collaborationMode: { mode: 'default' } };
        queue: Array<{ id: string; clientUserMessageId: unknown; input: unknown }> = [];
        notify?: (method: string, params: unknown) => void;
        abandoned?: () => void;
        serverRequest?: (request: NativeRequest) => void;
        responses: Array<{ id: string | number; result: unknown }> = [];
        setNotificationHandler(handler: typeof this.notify) { this.notify = handler; }
        setTransportAbandonedHandler(handler: (() => void) | null) { this.abandoned = handler ?? undefined; }
        setServerRequestHandler(handler: (request: NativeRequest) => void) { this.serverRequest = handler; }
        respond(id: string | number, result: unknown) { this.responses.push({ id, result }); }
        async connect() {}
        async initialize() { this.initialized = true; }
        isInitialized() { return this.initialized; }
        async disconnect() { this.initialized = false; }
        async listModels() { return { data: [{ id: 'mock', serviceTiers: [{ id: 'priority', name: 'Fast' }] }] }; }
        async request(method: string, params: Record<string, unknown> = {}) {
            if (method === 'thread/read' || method === 'thread/resume') return { ...this.settings, thread: structuredClone(this.thread) };
            if (method === 'thread/list') return { data: [] };
            if (method === 'thread/queue/list') return { data: this.queue };
            if (method === 'thread/settings/update') {
                this.settings = { ...this.settings, ...params };
                this.notify?.('thread/settings/updated', { threadId: 'thread', threadSettings: this.settings });
                return {};
            }
            if (method === 'thread/queue/update') {
                const entry = this.queue.find(item => item.id === params.queuedSubmissionId);
                if (!entry) throw new Error('queued submission not found');
                entry.input = params.input;
                return { queuedSubmission: entry };
            }
            if (method === 'thread/queue/delete') {
                const index = this.queue.findIndex(item => item.id === params.queuedSubmissionId);
                if (index < 0) return { deleted: false };
                this.queue.splice(index, 1);
                return { deleted: true };
            }
            if (method === 'thread/queue/add') {
                const entry = { id: `queued-${this.queue.length}`, clientUserMessageId: params.clientUserMessageId, input: params.input };
                this.queue.push(entry);
                return { queuedSubmission: entry };
            }
            throw new Error(`Unexpected request: ${method}`);
        }
    },
    isIndeterminateError: (error: unknown) => Boolean(error && typeof error === 'object'
        && 'indeterminate' in error && error.indeterminate === true)
}));
vi.mock('../utils/buildHapiMcpBridge', () => ({ buildHapiMcpBridge: vi.fn(async () => ({
    mcpServers: {}, server: { stop() {} }
})) }));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
    try { for (const cleanup of cleanups.splice(0)) await cleanup(); }
    finally { vi.useRealTimers(); }
});

async function fixture(opts?: { hubArchived?: boolean; end?: RootHost['end']; create?: RootHost['create'];
    desktopWake?: RootHost['desktopWake']; windowsDesktop?: RootHost['windowsDesktop']; directory?: string;
    attached?: boolean; beforeSubscribe?: RootHost['beforeSubscribe']; validateHistory?: RootHost['validateHistory']; initialState?: AgentState;
    desktop?: RootHost['desktop']; resumeSettings?: Record<string, unknown>; metadata?: Partial<Metadata>; turns?: NativeTurn[]; metadataFlushed?: boolean;
    preview?: Record<string, unknown> }) {
    const directory = opts?.directory ?? await mkdtemp(join(tmpdir(), 'hapi-shared-root-'));
    let state: AgentState = opts?.initialState ?? { steeringActive: true };
    let metadata: Metadata = { path: directory, host: 'test', flavor: 'codex', ...opts?.metadata };
    if (opts?.attached) metadata.codexRuntime = { kind: 'attached', bindingId: '11111111-1111-4111-8111-111111111111', state: 'attached' };
    let reconnect: (() => void) | null = null;
    let userMessage: Parameters<ApiSessionClient['onUserMessage']>[0] | undefined;
    let retryMessage: Parameters<ApiSessionClient['onRetryQueuedMessage']>[0] | undefined;
    const updateState = vi.fn((fn: (value: AgentState) => AgentState) => { state = fn(state); });
    const rpc = new Map<string, (raw: unknown) => Promise<unknown>>();
    const send = vi.fn();
    const events = vi.fn();
    const consumed = vi.fn();
    const uncertain = vi.fn();
    const sessionReady = vi.fn();
    const hubArchivedListeners: Array<() => void> = [];
    const session = {
        sessionId: 'sid', getMetadata: () => metadata,
        hubArchived: opts?.hubArchived ?? false,
        updateMetadata: (fn: (value: Metadata) => Metadata) => { metadata = fn(metadata); },
        updateAgentState: updateState, keepAlive: vi.fn(),
        onUserMessage: (callback: Parameters<ApiSessionClient['onUserMessage']>[0]) => { userMessage = callback; },
        onCancelQueuedMessage() {},
        onRetryQueuedMessage: (callback: Parameters<ApiSessionClient['onRetryQueuedMessage']>[0]) => { retryMessage = callback; },
        onReconnect: (fn: (() => void) | null) => { reconnect = fn; },
        on(event: string, listener: () => void) {
            if (event === 'hub-archived') hubArchivedListeners.push(listener);
        },
        rpcHandlerManager: { registerHandler: (name: string, handler: (raw: unknown) => Promise<unknown>) => rpc.set(name, handler) },
        sendSessionEvent: events, sendAgentMessage: send, emitSessionReady: sessionReady,
        sendUserMessage() {}, emitMessagesConsumed: consumed, emitSteerIndeterminate: uncertain, syncNativeQueuedMessage() {},
        sendSessionDeath() {}, async flush() {}, async flushMetadata() { return opts?.metadataFlushed ?? true; }, close() {}
    } as unknown as ApiSessionClient;
    const end = opts?.end ?? (async () => { throw new Error('Unexpected root archive'); });
    const root = new SharedCodexRoot({ session, sessionInfo: { agentState: state }, workingDirectory: directory } as SessionBootstrapResult, {
        directory, generation: 'test', endpoint: 'mock', settingsFor: () => undefined,
        create: opts?.create ?? (async () => { throw new Error('Unexpected root creation'); }),
        attached: opts?.attached, desktop: opts?.desktop, desktopWake: opts?.desktopWake, windowsDesktop: opts?.windowsDesktop,
        beforeSubscribe: opts?.beforeSubscribe, validateHistory: opts?.validateHistory,
        end
    } satisfies RootHost);
    cleanups.push(async () => { await root.close(false); await rm(directory, { recursive: true, force: true }); });
    await root.prepare();
    if (opts?.preview) Object.assign((root.client as unknown as { thread: object }).thread, opts.preview);
    if (opts?.turns) (root.client as unknown as { thread: { turns: NativeTurn[] } }).thread.turns = opts.turns;
    await root.bind('thread', { ...(opts?.desktop === 'view' ? {} : { model: 'mock' }), thread: { turns: [] }, ...opts?.resumeSettings },
        (opts?.attached ?? false) && opts?.desktop !== 'view');
    const native = root.client as unknown as {
        initialized: boolean;
        thread: { id: string; turns: NativeTurn[] };
        queue: Array<{ id: string; clientUserMessageId: string; input: unknown }>;
        notify(method: string, params: unknown): void;
        abandoned(): void;
        serverRequest(request: NativeRequest): void;
        responses: Array<{ id: string | number; result: unknown }>;
    };
    return {
session, root, native, rpc, send, events, consumed, uncertain, sessionReady,
        ledger: async () => JSON.parse(await readFile(join(directory, 'sid.queue.json'), 'utf8')),
        retry: (id: string) => retryMessage?.(id),
        submit: (text: string, id: string) => userMessage?.({ role: 'user', content: { type: 'text', text } }, id), metadata: () => metadata, state: () => state, updateState,
        drain: () => (root as unknown as { notifications: Promise<void> }).notifications,
        reconnect: () => reconnect?.(),
        emitHubArchived: () => { for (const listener of hubArchivedListeners) listener(); },
        hubArchivedListenerCount: () => hubArchivedListeners.length,
        end,
    };
}

it.each([['completed'], ['completed', 'failed'], ['failed', 'completed']])(
    'keeps queued child lifecycle ordered when history already contains terminal turns: %j', async (...statuses) => {
    const f = await fixture({ attached: true });
    const request = f.root.client.request.bind(f.root.client);
    const turns = statuses.map((status, index) => ({ id: `child-turn-${index}`, status,
        items: [{ id: `answer-${index}`, type: 'agentMessage', text: 'Already done.' }] }));
    vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
        if (method === 'thread/read' && (params as Record<string, unknown>)?.threadId === 'child') {
            return { thread: { id: 'child', parentThreadId: 'thread', turns } };
        }
        return request(method, params);
    });
    for (const turn of turns) {
        f.native.notify('turn/started', { threadId: 'child', turn: { id: turn.id, status: 'inProgress' } });
        f.native.notify('turn/completed', { threadId: 'child', turn });
    }
    await f.drain();
    const updates = f.send.mock.calls.map(([body]) => body).filter(body => body.type === 'agent-run-update');
    expect(updates.map(body => body.status)).toEqual(statuses.flatMap(status => ['running', status]));
    // A later turn in the same child can still legitimately run.
    f.native.notify('turn/started', { threadId: 'child', turn: { id: 'next-turn', status: 'inProgress' } });
    await f.drain();
    expect(f.send.mock.calls.at(-1)?.[0]).toMatchObject({ type: 'agent-run-update', status: 'running' });
});

describe('shared root startup collaboration mode', () => {
    it.each(['default', 'plan'] as const)('keeps the reported %s mode without sending another update', async mode => {
        const f = await fixture({ resumeSettings: { collaborationMode: { mode } } });
        const request = vi.spyOn(f.root.client, 'request');
        await f.root.activate({ collaborationMode: mode });
        expect(request.mock.calls.some(([method]) => method === 'thread/settings/update')).toBe(false);
        expect(f.sessionReady).toHaveBeenCalledOnce();
    });

    it.each(['plan', null])('requests Default when the resume response reports %s', async mode => {
        const f = await fixture({ resumeSettings: { collaborationMode: mode ? { mode } : null } });
        const request = vi.spyOn(f.root.client, 'request');
        await f.root.activate({ collaborationMode: 'default' });
        expect(request).toHaveBeenCalledWith('thread/settings/update', expect.objectContaining({
            collaborationMode: expect.objectContaining({ mode: 'default' })
        }));
        expect(f.sessionReady).toHaveBeenCalledOnce();
    });
});

describe('externally attached root', () => {
    it('skips MCP, instructions and initial settings injection, and disables lifecycle actions', async () => {
        const builds = vi.mocked(buildHapiMcpBridge).mock.calls.length;
        const calls = vi.spyOn(CodexAppServerClient.prototype, 'request');
        const beforeSubscribe = vi.fn(async () => {});
        const end = vi.fn(async () => {});
        try {
            const f = await fixture({ attached: true, end, beforeSubscribe });
            await f.root.activate({ permissionMode: 'yolo', model: 'must-not-inject' });
            expect(vi.mocked(buildHapiMcpBridge).mock.calls).toHaveLength(builds);
            expect(beforeSubscribe).toHaveBeenCalledWith('thread');
            expect(calls).toHaveBeenCalledWith('thread/resume', { threadId: 'thread' });
            expect(calls.mock.calls.some(([method]) => ['thread/start', 'thread/settings/update', 'thread/metadata/update'].includes(method))).toBe(false);
            expect(() => f.root.config({})).toThrow('cannot inject');
            expect(f.metadata().capabilities).toMatchObject({ terminal: false, conversationHistory: {
                forkCurrent: false, forkAtMessage: false, forkLatestCompleted: false, rewindToMessage: false } });
            await expect(f.rpc.get(RPC_METHODS.ClearConversation)!({})).rejects.toThrow('owning desktop');
            await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({})).rejects.toThrow('owning desktop');
            await f.root.close(false);
            expect(calls.mock.calls.some(([method]) => ['thread/archive', 'thread/queue/delete', 'turn/interrupt'].includes(method))).toBe(false);
        } finally { calls.mockRestore(); }
    });
    it.each(['thread/reverted', 'thread/rolledBack'])('freezes immediately on native %s', async method => {
        const end = vi.fn(async () => {}); const f = await fixture({ attached: true, end });
        await f.root.activate();
        f.native.notify(method, { threadId: 'thread' });
        expect(f.metadata().conversationHistoryDiverged).toBe(true);
        expect(f.metadata().codexRuntime?.state).toBe('history-changed');
        expect(end).toHaveBeenCalledWith(f.root, false, 'history-changed');
        await expect(f.rpc.get(RPC_METHODS.SetSessionConfig)!({ model: 'changed' })).rejects.toThrow('stopping');
    });
    it.each(['thread/deleted', 'thread/closed'])('detaches on native %s without archiving the engine', async method => {
        const end = vi.fn(async () => {}); const f = await fixture({ attached: true, end });
        await f.root.activate(); f.native.notify(method, { threadId: 'thread' }); await f.drain();
        expect(end).toHaveBeenCalledWith(f.root, false, 'unavailable');
    });
    it('fails closed on unverifiable native history and never reconnects a lost engine', async () => {
        const end = vi.fn(async () => {}); const f = await fixture({ attached: true, end });
        await f.root.activate();
        const request = vi.spyOn(f.root.client, 'request').mockRejectedValue(new Error('read unavailable'));
        await expect(f.root.refresh()).rejects.toThrow('read unavailable');
        expect(end).toHaveBeenCalledWith(f.root, false, 'unavailable');
        request.mockRestore();
        const other = await fixture({ attached: true, end }); await other.root.activate();
        other.native.initialized = false; other.native.abandoned();
        expect(end).toHaveBeenCalledWith(other.root, false, 'unavailable');
        expect(other.native.initialized).toBe(false);
    });
    it('revalidates history before an explicit native control instead of relying only on rewrite notifications', async () => {
        let changed = false;
        const validateHistory = vi.fn(async () => { if (changed) throw new Error('changed history'); });
        const end = vi.fn(async () => {}); const f = await fixture({ attached: true, end, validateHistory });
        await f.root.activate(); changed = true;
        const request = vi.spyOn(f.root.client, 'request');
        await expect(f.rpc.get(RPC_METHODS.SetSessionConfig)!({ model: 'must-not-apply' })).rejects.toThrow('changed history');
        expect(request.mock.calls.some(([method]) => method === 'thread/settings/update')).toBe(false);
        expect(end).toHaveBeenCalledWith(f.root, false, 'unavailable');
    });
});

describe('native readiness after Hub reconnect', () => {
    it('replays readiness only after an activated root revalidates native history', async () => {
        const f = await fixture()
        f.reconnect()
        await vi.waitFor(() => expect(f.state().steeringActive).toBe(false))
        expect(f.sessionReady).not.toHaveBeenCalled()
        await f.root.activate()
        expect(f.sessionReady).toHaveBeenCalledTimes(1)
        f.reconnect()
        await vi.waitFor(() => expect(f.sessionReady).toHaveBeenCalledTimes(2))
    })

    it('does not replay readiness if native revalidation fails', async () => {
        const f = await fixture()
        await f.root.activate()
        const read = vi.spyOn(f.root.client, 'request').mockRejectedValue(new Error('native unavailable'))
        f.reconnect()
        await vi.waitFor(() => expect(read).toHaveBeenCalledWith('thread/read', expect.anything()))
        await new Promise(resolve => setTimeout(resolve, 10))
        expect(f.sessionReady).toHaveBeenCalledTimes(1)
    })
})

describe('async question delivery', () => {
    const item = { type: 'agentMessage', id: 'async_call', delivery: 'async', text: 'Which client?',
        questions: [{ title: 'Which client?', options: ['Web', 'Terminal'] }] };

    const q = asyncQuestionsForItem('thread', item)[0];
    const answer = { id: q.id, answers: { [q.questionItemId]: { answers: ['Web'] } } };
    const desktop = async (mode: 'view' | 'desktop' = 'view', directory?: string, items: unknown[] = [item]) => {
        const wake = { check: vi.fn(async () => true), wake: vi.fn(async () => {}) };
        const f = await fixture({ attached: true, desktop: mode, desktopWake: wake, directory,
            turns: [{ id: 'turn', status: 'completed', items }] });
        await f.root.activate();
        const request = vi.spyOn(f.root.client, 'request');
        const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        return { ...f, request, wake, submitAnswer: () => submit(answer) };
    };

    const nextUserTurn = () => ({ id: 'next', status: 'completed', items: [
        { type: 'userMessage', id: 'new-input', content: [{ type: 'text', text: 'Move on' }] }
    ] });

    const followUp = { ...item, id: 'async_call_2', questions: [{ title: 'Where?', options: ['Local', 'Remote'] }] };
    const second = asyncQuestionsForItem('thread', followUp)[0];
    const batch = { id: q.id, turnId: 'turn', answers: {
        ...answer.answers, [second.questionItemId]: { answers: ['Local', 'user_note: laptop'] }
    } };
    const expectedReplies = [
        { questionItemId: q.questionItemId, question: q.title, answer: 'Web' },
        { questionItemId: second.questionItemId, question: second.title, answer: 'Local\nlaptop' }
    ];

    it('queues one native reply for a turn, locks every member across restart and projects the real receipts', async () => {
        const f = await desktop('view', undefined, [item, followUp]);
        const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        for (const member of [q, second]) expect(f.state().requests?.[member.id]).toMatchObject({
            desktopAnswer: 'ready', desktopQuestionTurnId: 'turn'
        });
        expect(await Promise.all([submit(batch), submit(batch)])).toEqual(Array(2).fill({ ok: true, status: 'queued' }));
        expect(f.native.queue).toHaveLength(1);
        expect(f.wake.wake).toHaveBeenCalledOnce();
        const queued = structuredClone(f.native.queue[0]);
        expect(asyncQuestionReplies((queued.input as { text: string }[])[0].text)).toEqual(expectedReplies);
        for (const member of [q, second]) {
            expect(f.state().requests?.[member.id].desktopAnswer).toBe('queued');
            expect(f.state().completedRequests?.[member.id]).toBeUndefined();
        }
        await f.root.close(false);
        const again = await desktop('view', f.metadata().path, [item, followUp]);
        for (const member of [q, second]) expect(again.state().requests?.[member.id].desktopAnswer).toBe('unconfirmed');
        const retry = again.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        await expect(retry(batch)).resolves.toMatchObject({ status: 'unconfirmed' });
        await expect(retry({ id: second.id, answers: { [second.questionItemId]: { answers: ['Remote'] } } }))
            .resolves.toMatchObject({ status: 'unconfirmed' });
        expect(again.native.queue).toHaveLength(0);
        again.native.thread.turns.push({ id: 'new', status: 'inProgress', items: [
            { type: 'userMessage', id: 'native', clientId: queued.clientUserMessageId, content: queued.input }
        ] });
        await again.root.pollDesktop();
        expect(again.state().completedRequests?.[q.id]).toMatchObject({ status: 'resolved', answers: answer.answers });
        expect(again.state().completedRequests?.[second.id]).toMatchObject({ status: 'resolved',
            answers: { [second.questionItemId]: { answers: ['user_note: Local\nlaptop'] } } });
        expect((await again.ledger()).answers).toBeUndefined();
    });

    const externalFirst = { type: 'userMessage', id: 'from-desktop', content: [{ type: 'text',
        text: '<send_user_message_question_reply>' + JSON.stringify([{ ...expectedReplies[0], answer: 'Terminal' }])
            + '</send_user_message_question_reply>' }] };
    const secondOnly = { id: second.id, answers: { [second.questionItemId]: { answers: ['Remote'] } } };

    it.each(['same', 'next', 'retired'])('withdraws the exact batch after a partial desktop receipt in the %s turn', async turn => {
        const f = await desktop('view', undefined, [item, followUp]);
        const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        const prior = { id: 'prior', clientUserMessageId: 'prior', input: [{ type: 'text', text: 'unrelated' }] };
        f.native.queue.push(prior);
        await submit(batch);
        const nativeId = f.native.queue[1].id;
        if (turn === 'same') f.native.thread.turns[0].items.push(externalFirst);
        else if (turn === 'next') f.native.thread.turns.push({ id: 'next', status: 'inProgress', items: [externalFirst] });
        else {
            f.native.thread.turns.push(nextUserTurn());
            await f.root.refresh();
            expect(f.native.queue).toHaveLength(2);
            expect((await f.ledger()).answers[q.id + ':answer'].retired).toBe(true);
            f.native.thread.turns[1].items.push(externalFirst);
        }
        await f.root.refresh();
        expect(f.native.queue).toEqual([prior]);
        expect(f.request).toHaveBeenCalledWith('thread/queue/delete', { threadId: 'thread', queuedSubmissionId: nativeId });
        expect((await f.ledger()).answers).toBeUndefined();
        expect(f.state().completedRequests?.[q.id]).toMatchObject({ status: 'resolved',
            answers: { [q.questionItemId]: { answers: ['Terminal'] } } });
        if (turn !== 'same') {
            expect(f.state().completedRequests?.[second.id]).toMatchObject({ status: 'canceled', reason: 'expired' });
            await expect(submit(secondOnly)).rejects.toMatchObject({ code: 'permission_request_inactive' });
        } else {
            expect(f.state().requests?.[second.id].desktopAnswer).toBe('ready');
            await expect(submit(secondOnly)).resolves.toMatchObject({ status: 'queued' });
            const text = (f.native.queue[1].input as { text: string }[])[0].text;
            expect(asyncQuestionReplies(text)).toEqual([{ ...expectedReplies[1], answer: 'Remote' }]);
        }
    });

    it.each(['withdrawn', 'edited', 'lost-ack'])('handles a partial response during queue admission (%s)', async race => {
        const f = await desktop('view', undefined, [item, followUp]);
        const real = CodexAppServerClient.prototype.request.bind(f.root.client);
        f.request.mockImplementation(async (method, params) => {
            const response = await real(method, params);
            if (method === 'thread/queue/add') {
                f.native.thread.turns[0].items.push(externalFirst);
                if (race === 'lost-ack') throw Object.assign(new Error('lost ACK'), { indeterminate: true });
            }
            if (method === 'thread/read' && race === 'edited' && f.native.queue.length) {
                f.native.queue[0].input = [{ type: 'text', text: 'edited after listing' }];
            }
            return response;
        });
        const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        if (race === 'withdrawn') {
            await expect(submit(batch)).rejects.toMatchObject({ code: 'operation_rejected' });
            expect(f.native.queue).toHaveLength(0);
            expect((await f.ledger()).answers).toBeUndefined();
            expect(f.state().requests?.[second.id].desktopAnswer).toBe('ready');
        } else {
            await expect(submit(batch)).resolves.toMatchObject({ status: 'unconfirmed' });
            await f.root.refresh();
            expect(f.native.queue).toHaveLength(1);
            expect(f.request.mock.calls.some(([m]) => m === 'thread/queue/delete')).toBe(false);
            expect(f.state().requests?.[second.id].desktopAnswer).toBe('unconfirmed');
        }
        expect(f.state().completedRequests?.[q.id].status).toBe('resolved');
        expect(f.wake.wake).not.toHaveBeenCalled();
    });

    it.each(['missing', 'edited', 'replaced', 'rejected', 'uncertain'])(
        'keeps unanswered siblings locked when the queued copy is %s', async failure => {
            const f = await desktop('view', undefined, [item, followUp]);
            const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
            await submit(batch);
            if (failure === 'missing') f.native.queue.length = 0;
            if (failure === 'edited') f.native.queue[0].input = [{ type: 'text', text: 'edited' }];
            if (failure === 'replaced') f.native.queue[0].id = 'someone-else';
            const real = CodexAppServerClient.prototype.request.bind(f.root.client);
            f.request.mockImplementation(async (method, params) => {
                if (method === 'thread/queue/delete') {
                    if (failure === 'uncertain') throw Object.assign(new Error('lost ACK'), { indeterminate: true });
                    return { deleted: false } as never;
                }
                return real(method, params);
            });
            f.native.thread.turns[0].items.push(externalFirst);
            await f.root.refresh();
            expect((await f.ledger()).answers).toBeDefined();
            expect(f.state().requests?.[second.id].desktopAnswer).toBe('unconfirmed');
            await expect(submit(secondOnly)).resolves.toMatchObject({ status: 'unconfirmed' });
            expect(f.request.mock.calls.filter(([m]) => m === 'thread/queue/add')).toHaveLength(1);
            expect(f.request.mock.calls.filter(([m]) => m === 'thread/queue/delete'))
                .toHaveLength(['rejected', 'uncertain'].includes(failure) ? 1 : 0);
        }
    );

    it('uses one direct input for a same-turn batch on a connected owner', async () => {
        const f = await desktop('desktop', undefined, [item, followUp]);
        const real = CodexAppServerClient.prototype.request.bind(f.root.client);
        f.request.mockImplementation(async (m, p) => m === 'turn/start' ? {} as never : real(m, p));
        const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        await expect(submit(batch)).resolves.toMatchObject({ status: 'sending' });
        await submit(batch);
        const starts = f.request.mock.calls.filter(([m]) => m === 'turn/start');
        expect(starts).toHaveLength(1);
        const params = starts[0][1] as { input: { text: string }[] };
        expect(asyncQuestionReplies(params.input[0].text)).toEqual(expectedReplies);
        expect(f.native.queue).toHaveLength(0);
    });

    it.each(['wrong-turn', 'invalid-answer', 'changed-item', 'dismissed', 'concurrent-reply', 'during-save'])(
        'does not submit any partial batch on %s', async failure => {
            const f = await desktop('view', undefined, [item, followUp]);
            const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
            const body = structuredClone(batch);
            const items = f.native.thread.turns[0].items;
            if (failure === 'wrong-turn') body.turnId = 'another';
            if (failure === 'invalid-answer') body.answers[second.questionItemId].answers = ['Not a choice'];
            if (failure === 'changed-item') items[1] = { ...followUp, questions: [{ title: 'Changed' }] };
            if (failure === 'dismissed') await f.rpc.get(RPC_METHODS.Permission)!({ id: second.id, approved: false });
            if (failure === 'concurrent-reply') items.push({ type: 'userMessage', id: 'from-desktop', content: [
                { type: 'text', text: '<send_user_message_question_reply>' + JSON.stringify([expectedReplies[1]])
                    + '</send_user_message_question_reply>' }
            ] });
            if (failure === 'during-save') {
                const real = CodexAppServerClient.prototype.request.bind(f.root.client);
                let reads = 0;
                f.request.mockImplementation(async (method, params) => {
                    if (method === 'thread/read' && ++reads === 3) items.pop();
                    return real(method, params);
                });
            }
            await expect(submit(body)).rejects.toMatchObject({
                code: failure === 'invalid-answer' ? 'operation_rejected' : 'permission_request_inactive'
            });
            expect(f.native.queue).toHaveLength(0);
            expect(f.wake.wake).not.toHaveBeenCalled();
            expect(f.state().requests?.[q.id].desktopAnswer).toBe('ready');
        }
    );

    it.each(['card', 'approve', 'dismiss', 'check'])('rejects a stale %s before any native side effect', async path => {
        const f = await desktop();
        f.native.thread.turns.push(nextUserTurn());
        const send = path === 'card' ? f.submitAnswer() : path === 'check'
            ? f.rpc.get(RPC_METHODS.CheckPermissionControl)!({ id: q.id })
            : f.rpc.get(RPC_METHODS.Permission)!({ ...answer, approved: path !== 'dismiss' });
        await expect(send).rejects.toMatchObject({ code: 'permission_request_inactive' });
        expect(f.state().requests?.[q.id]).toBeUndefined();
        expect(f.state().completedRequests?.[q.id]).toMatchObject({ status: 'canceled', reason: 'expired' });
        expect(f.state().completedRequests?.[q.id].decision).toBeUndefined();
        expect(f.wake.wake).not.toHaveBeenCalled();
        expect(f.request.mock.calls.every(([m]) => ['thread/read', 'thread/queue/list'].includes(m))).toBe(true);
    });

    it('honors a newer turn during persistence and does not queue a stale answer', async () => {
        const f = await desktop();
        const real = CodexAppServerClient.prototype.request.bind(f.root.client);
        let reads = 0;
        f.request.mockImplementation(async (method, params) => {
            if (method === 'thread/read' && ++reads === 3) f.native.thread.turns.push(nextUserTurn());
            return real(method, params);
        });
        await expect(f.submitAnswer()).rejects.toMatchObject({ code: 'permission_request_inactive' });
        expect(f.native.queue).toHaveLength(0);
        expect(f.wake.wake).not.toHaveBeenCalled();
    });

    it('keeps a previously admitted native queued answer and reconciles a later receipt', async () => {
        const f = await desktop();
        f.native.queue.push({ id: 'first', clientUserMessageId: 'first', input: [{ type: 'text', text: 'Move on' }] });
        await f.submitAnswer();
        const queued = f.native.queue[1];
        f.native.queue.shift();
        f.native.thread.turns.push(nextUserTurn());
        await f.root.pollDesktop();
        expect(f.native.queue).toEqual([queued]);
        expect(f.state().requests?.[q.id]).toBeUndefined();
        expect(f.state().completedRequests?.[q.id].reason).toBe('expired');
        await expect(f.submitAnswer()).rejects.toMatchObject({ code: 'permission_request_inactive' });
        expect(f.request.mock.calls.filter(([m]) => m === 'thread/queue/add')).toHaveLength(1);
        expect(f.request.mock.calls.filter(([m]) => m === 'thread/queue/delete')).toHaveLength(0);
        expect(f.wake.wake).toHaveBeenCalledOnce();
        f.native.queue.length = 0;
        f.native.thread.turns.push({ id: 'ack', status: 'inProgress', items: [
            { type: 'userMessage', id: 'answer', clientId: queued.clientUserMessageId, content: queued.input }
        ] });
        await f.root.refresh();
        expect(f.state().completedRequests?.[q.id]).toMatchObject({ status: 'resolved', answers: answer.answers });
        expect((await f.ledger()).answers).toBeUndefined();
    });

    it('does not revive two historical questions during initial projection or reconnect', async () => {
        const f = await fixture({ attached: true, desktop: 'view', turns: [
            { id: 'old', status: 'completed', items: [item] },
            { id: 'later', status: 'completed', items: [{ ...item, id: 'other' }] },
            nextUserTurn()
        ] });
        await f.root.activate();
        for (const id of [q.id, asyncQuestionsForItem('thread', { ...item, id: 'other' })[0].id]) {
            expect(f.state().completedRequests?.[id]).toMatchObject({ reason: 'expired' });
            expect(f.state().requests?.[id]).toBeUndefined();
        }
        f.native.notify('item/completed', { threadId: 'thread', turnId: 'old', item });
        await f.drain(); await f.root.refresh();
        expect(Object.keys(f.state().requests ?? {})).toHaveLength(0);
    });

    it('queues exactly once behind prior input and waits for matching native history without taking control', async () => {
        const f = await desktop();
        f.native.queue.push({ id: 'first', clientUserMessageId: 'first', input: [{ type: 'text', text: 'prior' }] });
        expect(f.state().requests?.[q.id].desktopAnswer).toBe('ready');
        const results = await Promise.all([f.submitAnswer(), f.submitAnswer()]);
        expect(results).toEqual(Array(2).fill({ ok: true, status: 'queued' }));
        expect(f.native.queue.map(i => i.clientUserMessageId)).toEqual(['first', q.id + ':answer']);
        expect(f.wake.wake).toHaveBeenCalledOnce();
        expect(f.state().requests?.[q.id].desktopAnswer).toBe('queued');
        const queued = f.native.queue.pop()!;
        await f.root.pollDesktop();
        expect(f.state().requests?.[q.id].desktopAnswer).toBe('unconfirmed');
        expect(f.state().completedRequests?.[q.id]).toBeUndefined();
        await f.submitAnswer();
        f.native.thread.turns.push({ id: 'next', status: 'inProgress', items: [
            { type: 'userMessage', id: 'answer', clientId: queued.clientUserMessageId, content: queued.input }
        ] });
        await f.root.pollDesktop();
        expect(f.state().completedRequests?.[q.id]).toMatchObject({ status: 'resolved', answers: answer.answers });
        expect(f.state().requests?.[q.id]).toBeUndefined();
        expect(f.request.mock.calls.filter(([m]) => m === 'thread/queue/add')).toHaveLength(1);
        expect(f.request.mock.calls.some(([m]) => ['thread/resume', 'turn/start', 'turn/interrupt', 'thread/queue/start'].includes(m))).toBe(false);
    });

    it('recovers uncertain submissions after a restart and retries only wake for the unchanged queue item', async () => {
        const f = await desktop();
        f.wake.wake.mockRejectedValueOnce(new Error('Unavailable'));
        expect(await f.submitAnswer()).toEqual({ ok: true, status: 'unconfirmed' });
        const queued = structuredClone(f.native.queue);
        await f.root.close(false);
        const again = await desktop('view', f.metadata().path);
        expect(again.state().requests?.[q.id].desktopAnswer).toBe('unconfirmed');
        again.native.queue = queued;
        vi.useFakeTimers();
        vi.setSystemTime(Date.now() + 3000);
        await again.root.pollDesktop();
        expect(again.wake.wake).toHaveBeenCalledOnce();
        expect(await again.submitAnswer()).toMatchObject({ status: 'queued' });
        again.native.queue[0].input = [{ type: 'text', text: 'edited on desktop' }];
        vi.setSystemTime(Date.now() + 10000);
        await again.root.pollDesktop();
        expect(again.state().requests?.[q.id].desktopAnswer).toBe('unconfirmed');
        expect(again.wake.wake).toHaveBeenCalledOnce();
        expect(again.request.mock.calls.some(([m]) => m === 'thread/queue/add')).toBe(false);
    });

    it('rejects changed owner, wrong question and forged approval payloads, and dismisses locally', async () => {
        const f = await desktop();
        const submit = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
        await expect(submit({ ...answer, approved: true })).rejects.toThrow();
        await expect(submit({ id: q.id, answers: { other: { answers: ['Web'] } } })).rejects.toMatchObject({ code: 'operation_rejected' });
        f.wake.check.mockResolvedValue(false);
        await expect(f.submitAnswer()).rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        expect(f.state().requests?.[q.id].desktopAnswer).toBeUndefined();
        f.wake.check.mockResolvedValue(true);
        await f.root.refresh();
        f.request.mockClear();
        await f.rpc.get(RPC_METHODS.Permission)!({ id: q.id, approved: false });
        expect(f.state().completedRequests?.[q.id]).toMatchObject({ status: 'canceled', decision: 'denied' });
        expect(f.request.mock.calls.map(([method]) => method)).toEqual(['thread/read', 'thread/read']);
        expect(f.wake.wake).not.toHaveBeenCalled();
    });

    it('honors a competing desktop answer before queueing', async () => {
        const f = await desktop();
        f.native.thread.turns[0].items.push({ type: 'userMessage', id: 'native', content: [{ type: 'text',
            text: '<send_user_message_question_reply>' + JSON.stringify([{ questionItemId: q.questionItemId, answer: 'Terminal' }])
                + '</send_user_message_question_reply>' }] });
        expect(await f.submitAnswer()).toMatchObject({ status: 'resolved' });
        expect(f.state().completedRequests?.[q.id].answers).toEqual({ [q.questionItemId]: { answers: ['Terminal'] } });
        expect(f.wake.wake).not.toHaveBeenCalled();
        expect(f.native.queue).toHaveLength(0);
    });

    it('reconciles a lost queue ACK without submitting twice and bounds wake attempts', async () => {
        const f = await desktop();
        const real = CodexAppServerClient.prototype.request.bind(f.root.client);
        f.request.mockImplementation(async (m, p) => {
            const result = await real(m, p);
            if (m === 'thread/queue/add') throw Object.assign(new Error('lost ACK'), { indeterminate: true });
            return result;
        });
        expect(await f.submitAnswer()).toMatchObject({ status: 'unconfirmed' });
        vi.useFakeTimers();
        for (let i = 0; i < 5; i++) {
            vi.setSystemTime(Date.now() + 9_000);
            await f.root.pollDesktop();
            await f.submitAnswer();
        }
        expect(f.native.queue).toHaveLength(1);
        expect(f.wake.wake).toHaveBeenCalledTimes(3);
        expect(f.state().requests?.[q.id].desktopAnswer).toBe('unconfirmed');
    });

    it.each(['working', 'lost wake', 'edited queue', 'unverified desktop'] as const)(
        'accepts one phone answer on a normally opened Windows desktop: %s', async situation => {
            const wake = {
                check: vi.fn(async () => situation !== 'unverified desktop'),
                wake: vi.fn(async () => { if (situation === 'lost wake') throw new Error('no confirmation'); })
            };
            const turn = { id: 'turn', status: 'interrupted', completedAt: null, durationMs: null, items: [item] };
            const f = await fixture({ attached: true, desktop: 'view', desktopWake: wake,
                windowsDesktop: { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} },
                turns: [turn] });
            await f.root.activate();
            const real = f.root.client.request.bind(f.root.client);
            const rpc = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
                if (method === 'thread/resume') throw new Error('thread already has an active writer');
                return real(method, params);
            });
            const send = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
            if (situation === 'unverified desktop') {
                await expect(send(answer)).rejects.toMatchObject({ code: 'desktop_control_unavailable' });
                expect(f.native.queue).toHaveLength(0);
                expect(wake.wake).not.toHaveBeenCalled();
                return;
            }
            await expect(send(answer)).resolves.toMatchObject({ status: 'queued' });
            expect(wake.wake).toHaveBeenCalledOnce();
            await send(answer);
            expect(f.native.queue).toHaveLength(1);
            expect(f.state().completedRequests?.[q.id]).toBeUndefined();
            const queued = f.native.queue[0];
            if (situation === 'edited queue') queued.input = [{ type: 'text', text: 'different' }];
            vi.useFakeTimers();
            for (const seconds of [3, 6, 9, 60]) {
                vi.setSystemTime(Date.now() + seconds * 1000);
                await f.root.pollDesktop();
            }
            expect(wake.wake).toHaveBeenCalledTimes(situation === 'edited queue' ? 1 : 3);
            expect(f.native.queue).toHaveLength(1);
            expect(f.state().requests?.[q.id]?.desktopAnswer).toBe('unconfirmed');
            if (situation === 'edited queue') return;
            f.native.queue.length = 0;
            f.native.thread.turns[0].status = 'completed';
            f.native.thread.turns.push({ id: 'receipt', status: 'completed', items: [
                { type: 'userMessage', id: 'native', clientId: queued.clientUserMessageId, content: queued.input }
            ] });
            await f.root.pollDesktop();
            expect(f.state().completedRequests?.[q.id]).toMatchObject({ status: 'resolved', answers: answer.answers });
            expect(f.root.desktopMode).toBe('view');
            expect(rpc.mock.calls.filter(([m]) => m === 'thread/queue/add')).toHaveLength(1);
            expect(rpc.mock.calls.some(([m]) => ['turn/start', 'turn/interrupt', 'turn/steer', 'thread/queue/delete'].includes(m))).toBe(false);
        });

    it('returns to view after a second Windows answer despite a retired first answer with a lost receipt', async () => {
        const windowsDesktop = { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} };
        const first = await fixture({ attached: true, desktop: 'view', windowsDesktop,
            turns: [{ id: 'turn', status: 'completed', items: [item] }] });
        await first.root.activate();
        const busy = (f: typeof first) => {
            const real = f.root.client.request.bind(f.root.client);
            return vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
                if (method === 'thread/resume') throw new Error('thread already has an active writer');
                return real(method, params);
            });
        };
        const original = busy(first);
        await expect(first.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!(answer)).resolves.toMatchObject({ status: 'queued' });
        const missing = first.native.queue.shift()!;
        await first.root.pollDesktop();
        expect(first.state().requests?.[q.id].desktopAnswer).toBe('unconfirmed');
        await first.root.close(false);

        // A different native turn supersedes the unanswered first question while the reader is offline.
        const f = await fixture({ attached: true, desktop: 'view', windowsDesktop, directory: first.metadata().path,
            turns: [...first.native.thread.turns, { id: 'second', status: 'completed', items: [followUp] }] });
        await f.root.activate();
        const resumed = busy(f);
        expect(f.state().requests?.[second.id]?.desktopAnswer).toBe('ready');
        expect((await f.ledger()).answers[missing.clientUserMessageId]?.retired).toBe(true);
        const secondAnswer = { id: second.id, answers: { [second.questionItemId]: { answers: ['Local'] } } };
        await expect(f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!(secondAnswer)).resolves.toMatchObject({ status: 'queued' });
        const accepted = f.native.queue.shift()!;
        f.native.thread.turns.push({ id: 'receipt', status: 'completed', items: [
            { type: 'userMessage', id: 'native', clientId: accepted.clientUserMessageId, content: accepted.input }
        ] });
        f.native.queue.push(missing);
        await f.root.pollDesktop();
        expect(f.state().completedRequests?.[second.id]).toMatchObject({ status: 'resolved', answers: secondAnswer.answers });
        expect(f.root.desktopMode).toBe('queue');
        expect(f.native.queue).toEqual([missing]);
        f.native.queue.shift();
        await f.root.pollDesktop();
        expect(f.root.desktopMode).toBe('view');
        expect((await f.ledger()).answers[missing.clientUserMessageId]?.retired).toBe(true);
        expect(f.state().completedRequests?.[q.id]?.status).not.toBe('resolved');
        const calls = [...original.mock.calls, ...resumed.mock.calls];
        expect(calls.filter(([m]) => m === 'thread/queue/add')).toHaveLength(2);
        expect(calls.some(([m]) => ['thread/queue/delete', 'turn/start', 'turn/steer'].includes(m))).toBe(false);
    });

    it.each(['late', 'in progress', 'other input', 'lost queue item', 'no receipt', 'mac'] as const)(
        'only returns a Windows reader to view after a settled native answer: %s', async outcome => {
            const windows = outcome !== 'mac';
            const f = await fixture({ attached: true, desktop: 'view',
                ...(windows
                    ? { windowsDesktop: { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} } }
                    : { desktopWake: { check: async () => true, wake: async () => {} } }),
                turns: [{ id: 'turn', status: 'completed', items: [item] }] });
            await f.root.activate();
            const real = f.root.client.request.bind(f.root.client);
            const rpc = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
                if (method === 'thread/resume') throw new Error('thread already has an active writer');
                return real(method, params);
            });
            const send = f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!;
            await expect(send(answer)).resolves.toEqual({ ok: true, status: 'queued' });
            expect(f.root.desktopMode).toBe('queue');
            const queued = f.native.queue[0];
            if (windows) {
                vi.useFakeTimers();
                vi.setSystemTime(Date.now() + 61_000);
                await f.root.pollDesktop();
                expect(f.state().requests?.[q.id].desktopAnswer).toBe('unconfirmed');
                await expect(send(answer)).resolves.toEqual({ ok: true, status: 'unconfirmed' });
                expect(f.native.queue).toHaveLength(1);
                expect(f.state().completedRequests?.[q.id]).toBeUndefined();
                expect(f.root.desktopMode).toBe('queue');
                expect(rpc.mock.calls.filter(([m]) => m === 'thread/resume')).toHaveLength(2);
            }
            if (outcome !== 'no receipt') f.native.queue.length = 0;
            if (outcome === 'other input') {
                f.native.queue.push({ id: 'prior', clientUserMessageId: 'another', input: [{ type: 'text', text: 'other' }] });
            }
            const receipt = !['lost queue item', 'no receipt'].includes(outcome);
            if (receipt) f.native.thread.turns.push({ id: 'received', status: outcome === 'in progress' ? 'inProgress' : 'completed',
                items: [{ type: 'userMessage', id: 'native', clientId: queued.clientUserMessageId, content: queued.input }] });
            await f.root.pollDesktop();
            if (outcome === 'in progress') {
                expect(f.root.desktopMode).toBe('queue');
                f.native.thread.turns[1].status = 'completed';
                await f.root.pollDesktop();
            }
            if (receipt) expect(f.state().completedRequests?.[q.id]).toMatchObject({ status: 'resolved', answers: answer.answers });
            else expect(f.state().completedRequests?.[q.id]).toBeUndefined();
            expect(f.root.desktopMode).toBe(windows && receipt && outcome !== 'other input' ? 'view' : 'queue');
            expect(rpc.mock.calls.filter(([m]) => m === 'thread/queue/add')).toHaveLength(1);
            expect(rpc.mock.calls.some(([m]) => ['thread/queue/start', 'turn/start', 'turn/steer', 'turn/interrupt', 'thread/queue/delete'].includes(m))).toBe(false);
        });

    it.each(['released', 'replaced', 'edited', 'other head', 'uncertain'] as const)(
        'checks a Windows answer still pending after a long-held writer: %s', async outcome => {
            const f = await fixture({ attached: true, desktop: 'view',
                windowsDesktop: { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} },
                turns: [{ id: 'turn', status: 'completed', items: [item] }] });
            await f.root.activate();
            let busy = true;
            const real = f.root.client.request.bind(f.root.client);
            const rpc = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
                if (method === 'thread/resume' && busy) {
                    if (outcome === 'uncertain') throw new Error('connection lost');
                    throw new Error('thread already has an active writer');
                }
                return real(method, params);
            });
            await f.rpc.get(RPC_METHODS.AnswerDesktopQuestion)!(answer);
            const resumes = () => rpc.mock.calls.filter(([method]) => method === 'thread/resume').length;
            vi.useFakeTimers();
            for (const seconds of [3, 6, 10, 50]) {
                vi.setSystemTime(Date.now() + seconds * 1000);
                await f.root.pollDesktop();
            }
            expect(f.native.queue).toHaveLength(1);
            const before = resumes();
            if (outcome === 'replaced') f.native.queue[0].id = 'replacement';
            if (outcome === 'edited') f.native.queue[0].input = [{ type: 'text', text: 'different' }];
            if (outcome === 'other head') f.native.queue.unshift({ ...f.native.queue[0], id: 'other', clientUserMessageId: 'external' });
            busy = false;
            vi.setSystemTime(Date.now() + 30_000);
            await f.root.pollDesktop();
            expect(resumes()).toBe(before + (outcome === 'released' ? 1 : 0));
            if (outcome === 'released') expect(f.root.desktopMode).toBe('background');
            expect(f.state().completedRequests?.[q.id]?.status).not.toBe('resolved');
            expect(rpc.mock.calls.filter(([method]) => method === 'thread/queue/add')).toHaveLength(1);
        });

    it('never wakes the Mac for a changed question or a missing binding', async () => {
        const f = await desktop();
        f.native.thread.turns[0].items = [{ ...item, questions: [{ title: 'New question?', options: ['Web'] }] }];
        await expect(f.submitAnswer()).rejects.toMatchObject({ code: 'permission_request_inactive' });
        f.native.thread.id = 'different';
        await expect(f.submitAnswer()).rejects.toMatchObject({ code: 'permission_thread_unavailable' });
        expect(f.wake.wake).not.toHaveBeenCalled();
        expect(f.native.queue).toHaveLength(0);
    });

    it.each([true, false])('uses the connected owner directly (active: %s)', async active => {
        const f = await desktop('desktop');
        if (active) f.native.thread.turns[0].status = 'inProgress';
        const method = active ? 'turn/steer' : 'turn/start';
        const real = CodexAppServerClient.prototype.request.bind(f.root.client);
        f.request.mockImplementation(async (m, p) => m === method ? {} as never : real(m, p));
        expect(await f.submitAnswer()).toMatchObject({ status: 'sending' });
        expect(f.request).toHaveBeenCalledWith(method, expect.objectContaining({ threadId: 'thread', clientUserMessageId: q.id + ':answer' }));
        expect(f.wake.wake).not.toHaveBeenCalled();
        expect(f.native.queue).toHaveLength(0);
    });

    it('keeps Mac-owned requests read-only until explicit control check succeeds', async () => {
        const f = await fixture({ attached: true, desktop: 'view', turns: [{ id: 'turn', status: 'completed', items: [item] }] });
        await f.root.activate();
        const q = asyncQuestionsForItem('thread', item)[0];
        const answer = { id: q.id, approved: true, answers: { [q.questionItemId]: ['Web'] } };
        const reply = f.rpc.get(RPC_METHODS.Permission)!;
        const check = f.rpc.get(RPC_METHODS.CheckPermissionControl)!;
        const native = f.root.client.request.bind(f.root.client);
        let busy = true;
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'thread/resume' && busy) throw new Error('thread already has an active writer');
            if (method === 'turn/start') return {} as never;
            return native(method, params);
        });

        await expect(reply(answer)).rejects.toMatchObject({ code: 'permission_control_check_required' });
        expect(request).not.toHaveBeenCalledWith('thread/resume', expect.anything());
        await expect(check({ id: q.id })).rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        expect(f.root.desktopMode).toBe('queue');
        await expect(reply({ id: q.id, approved: false })).rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        expect(f.state().requests?.[q.id]).toBeDefined();
        expect(request).not.toHaveBeenCalledWith('turn/start', expect.anything());

        busy = false;
        await expect(check({ id: q.id })).resolves.toEqual({ ok: true });
        expect(f.root.desktopMode).toBe('background');
        await reply(answer);
        expect(request).toHaveBeenCalledWith('turn/start', expect.objectContaining({ threadId: 'thread' }));
    });

    it('retires the question if the Mac answer arrives after check and before submit', async () => {
        const f = await fixture({ attached: true, desktop: 'desktop', turns: [{ id: 'turn', status: 'completed', items: [item] }] });
        await f.root.activate();
        const q = asyncQuestionsForItem('thread', item)[0];
        const request = vi.spyOn(f.root.client, 'request');
        await expect(f.rpc.get(RPC_METHODS.CheckPermissionControl)!({ id: q.id })).resolves.toEqual({ ok: true });
        f.native.thread.turns[0].items.push({ type: 'userMessage', id: 'mac-answer', content: [{
            type: 'text', text: '<send_user_message_question_reply>' + JSON.stringify([{
                questionItemId: q.questionItemId, answer: 'Terminal'
            }]) + '</send_user_message_question_reply>'
        }] });
        await expect(f.rpc.get(RPC_METHODS.Permission)!({ id: q.id, approved: true, answers: { [q.questionItemId]: ['Web'] } }))
            .rejects.toMatchObject({ code: 'permission_request_inactive' });
        expect(request).not.toHaveBeenCalledWith('turn/start', expect.anything());
        expect(f.state().completedRequests?.[q.id]?.status).toBe('resolved');
    });

    it.each([
        ['thread not found: thread', false, 'permission_thread_unavailable'],
        ['connection lost after dispatch', true, 'operation_unconfirmed']
    ] as const)('distinguishes %s from a writer conflict', async (message, indeterminate, code) => {
        const f = await fixture({ attached: true, desktop: indeterminate ? 'desktop' : 'view',
            turns: [{ id: 'turn', status: 'completed', items: [item] }] });
        await f.root.activate();
        const q = asyncQuestionsForItem('thread', item)[0];
        const native = f.root.client.request.bind(f.root.client);
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'turn/start') throw Object.assign(new Error(message), { indeterminate });
            return native(method, params);
        });
        const check = f.rpc.get(RPC_METHODS.CheckPermissionControl)!;
        const reply = f.rpc.get(RPC_METHODS.Permission)!;
        const answer = { id: q.id, approved: true, answers: { [q.questionItemId]: ['Web'] } };
        await expect(check({ id: q.id })).resolves.toEqual({ ok: true });
        if (!indeterminate) expect(f.root.desktopMode).toBe('background');
        await expect(reply(answer)).rejects.toMatchObject({ code });
        expect(f.root.desktopMode).toBe(indeterminate ? 'desktop' : 'view');
        expect(f.state().requests?.[q.id]).toBeDefined();
        if (indeterminate) {
            await expect(check({ id: q.id })).rejects.toMatchObject({ code: 'operation_unconfirmed' });
            await expect(reply(answer)).rejects.toMatchObject({ code: 'operation_unconfirmed' });
        } else {
            await expect(check({ id: q.id })).resolves.toEqual({ ok: true });
            expect(f.root.desktopMode).toBe('background');
        }
        expect(request.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1);
    });

    it.each([false, true])('routes question answers through native user input (active: %s)', async active => {
        const f = await fixture(); await f.root.activate();
        f.native.thread.turns = [{ id: 'turn', status: active ? 'inProgress' : 'completed', items: [item] }];
        if (active) f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'turn', status: 'inProgress' } });
        f.native.notify('item/completed', { threadId: 'thread', turnId: 'turn', item });
        await f.drain();
        const q = asyncQuestionsForItem('thread', item)[0];
        expect(f.state().requests![q.id].tool).toBe('request_user_input');
        const method = active ? 'turn/steer' : 'turn/start';
        const original = f.root.client.request.bind(f.root.client);
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (name, params) => {
            if (name !== method) return original(name, params);
            const p = params as Record<string, unknown>;
            f.native.notify('item/completed', { threadId: 'thread', turnId: 'answer-turn', item: {
                type: 'userMessage', id: 'native-answer', clientId: p.clientUserMessageId, content: p.input
            } });
            return {};
        });
        try {
            await f.rpc.get(RPC_METHODS.Permission)!({ id: q.id, approved: true, answers: { [q.questionItemId]: ['Web'] } });
            await f.drain();
            expect(request).toHaveBeenCalledWith(method, expect.objectContaining({ threadId: 'thread',
                ...(active ? { expectedTurnId: 'turn' } : {}), input: [expect.objectContaining({ text: expect.stringContaining(q.questionItemId.replaceAll('"', '\\"')) })] }));
            expect(f.native.responses).toEqual([]);
            expect(f.state().requests![q.id]).toBeUndefined();
            expect(f.state().completedRequests![q.id]).toMatchObject({ status: 'resolved' });
        } finally { request.mockRestore(); }
    });

    it('preserves an explicit dismissal when a new root replays the same native thread', async () => {
        const before = await fixture(); await before.root.activate();
        before.native.thread.turns = [{ id: 'turn', status: 'completed', items: [item] }];
        before.native.notify('item/completed', { threadId: 'thread', turnId: 'turn', item });
        await before.drain();
        const q = asyncQuestionsForItem('thread', item)[0];
        await before.rpc.get(RPC_METHODS.Permission)!({ id: q.id, approved: false });
        await before.root.close(false);

        const after = await fixture({ initialState: before.state() });
        after.native.thread.turns = [{ id: 'turn', status: 'completed', items: [item] }];
        await after.root.refresh();
        expect(after.state().requests?.[q.id]).toBeUndefined();
        expect(after.state().completedRequests?.[q.id]).toMatchObject({ status: 'canceled', decision: 'denied' });
    });

    it('retains unanswered questions across turn completion and native reconnect', async () => {
        const f = await fixture(); await f.root.activate();
        f.native.thread.turns = [{ id: 'turn', status: 'completed', items: [item] }];
        f.native.notify('item/completed', { threadId: 'thread', turnId: 'turn', item });
        f.native.notify('turn/completed', { threadId: 'thread', turn: f.native.thread.turns[0] });
        await f.drain();
        const q = asyncQuestionsForItem('thread', item)[0];
        expect(f.state().requests![q.id]).toBeDefined();
        f.native.initialized = false; f.native.abandoned();
        await vi.waitFor(() => expect(f.native.initialized).toBe(true));
        await f.root.refresh();
        expect(f.state().requests![q.id]).toBeDefined();
        expect(f.state().completedRequests?.[q.id]).toBeUndefined();
    });
});

async function startCompaction(f: Awaited<ReturnType<typeof fixture>>, id = 'input', turnId = 'compacting-turn') {
    f.native.queue = [{ id: `native-${id}`, clientUserMessageId: id, input: [{ type: 'text', text: id }] }];
    await f.root.refresh();
    f.native.queue = [];
    // Native removes input before announcing the turn and before recording userMessage.
    f.native.notify('thread/queue/changed', { threadId: 'thread' });
    await vi.waitFor(() => expect(f.uncertain).toHaveBeenCalledWith(expect.arrayContaining([id])));
    const turn = { id: turnId, status: 'inProgress', items: [] };
    f.native.thread.turns.push(turn);
    f.native.notify('turn/started', { threadId: 'thread', turn });
    f.native.notify('item/started', { threadId: 'thread', turnId, item: { id: 'compact', type: 'contextCompaction' } });
    return turn;
}

describe('history stored by the pre-shared launcher (#2086)', () => {
    const turn = (id: string, text = id): NativeTurn => ({ id, status: 'completed', items: [{ id: `${id}-answer`, type: 'agentMessage', text }] });
    const replayed = (f: Awaited<ReturnType<typeof fixture>>) => f.send.mock.calls.map(([body]) => body.message ?? body);

    it('captures the stored turns once and replays only later ones, also after a restart', async () => {
        const f = await fixture({ metadata: { codexLegacyTurns: {} }, turns: [turn('old-1', 'same text'), turn('old-2')] });
        expect(f.send).not.toHaveBeenCalled();
        expect(f.metadata().codexLegacyTurns).toEqual({ thread: ['old-1', 'old-2'] });

        f.native.thread.turns.push(turn('new', 'same text'));
        await f.root.refresh();
        expect(replayed(f)).toEqual(['same text']);
        expect(f.send.mock.calls[0][1]).toBe('codex:thread:new:new-answer:agent_message');

        const restarted = await fixture({ metadata: { codexLegacyTurns: f.metadata().codexLegacyTurns }, turns: f.native.thread.turns });
        expect(replayed(restarted)).toEqual(['same text']);
        expect(restarted.metadata().codexLegacyTurns).toEqual({ thread: ['old-1', 'old-2'] });
    });

    it('keeps the full stable-id replay for sessions the shared launcher created', async () => {
        const f = await fixture({ turns: [turn('old')] });
        expect(replayed(f)).toEqual(['old']);
        expect(f.metadata().codexLegacyTurns).toBeUndefined();
    });

    it('captures child threads per turn, retries a flaky read, and keeps replaying an unreadable one', async () => {
        const children: Record<string, NativeTurn[]> = { child: [turn('child-old')], flaky: [turn('flaky-old')], broken: [turn('broken-old')] };
        let readable = false; let flakyFailures = 1;
        const request = vi.spyOn(CodexAppServerClient.prototype, 'request').mockImplementation(async function (this: CodexAppServerClient, method, params) {
            const id = String((params as Record<string, unknown> | undefined)?.threadId);
            if (method === 'thread/list') return { data: Object.keys(children).map(id => ({ id, parentThreadId: 'thread' })) };
            if (method === 'thread/loaded/list') return { data: [] };
            if (method === 'thread/read' && id in children) {
                if (id === 'broken' && !readable) throw new Error('unreadable');
                if (id === 'flaky' && flakyFailures-- > 0) throw new Error('transient');
                return { thread: { id, parentThreadId: 'thread', turns: children[id] } };
            }
            return { model: 'mock', thread: { id: 'thread', turns: [] }, data: [] };
        });
        try {
            const f = await fixture({ metadata: { codexLegacyTurns: {} } });
            expect(f.send).not.toHaveBeenCalled();
            expect(f.metadata().codexLegacyTurns).toEqual({ thread: [], child: ['child-old'], flaky: ['flaky-old'], broken: [] });

            // A reply the Hub missed while disconnected must still be recoverable.
            readable = true;
            for (const id of Object.keys(children)) children[id].push(turn(`${id}-new`));
            await (f.root as unknown as { refreshChildren(subscribe: boolean): Promise<void> }).refreshChildren(false);
            expect(replayed(f).filter(body => body.type === 'message').map(body => body.message).sort())
                .toEqual(['broken-new', 'broken-old', 'child-new', 'flaky-new']);
        } finally { request.mockRestore(); }
    });

    it('fails the bind when the capture cannot be persisted', async () => {
        await expect(fixture({ metadata: { codexLegacyTurns: {} }, metadataFlushed: false })).rejects.toThrow('legacy Codex history boundary');
    });
});

describe('optional bounded history replay', () => {
    it.each([
        { configured: ' other, thread ', fullHistory: false, bounded: true },
        { configured: ' * ', fullHistory: false, bounded: true },
        { configured: '*', fullHistory: true, bounded: false },
        { configured: 'other', fullHistory: false, bounded: false },
        { configured: '', fullHistory: false, bounded: false },
    ])('reads the expected history window: %j', async ({ configured, fullHistory, bounded }) => {
        const f = await fixture();
        vi.stubEnv('HAPI_CODEX_LAZY_HISTORY_IDS', configured);
        const request = vi.spyOn(f.root.client, 'request');
        request.mockResolvedValueOnce({ thread: { id: 'thread', historyMode: 'paginated' } });
        if (bounded) request.mockResolvedValueOnce({ data: [{ id: 'new', items: [] }], nextCursor: 'older' });
        else request.mockResolvedValueOnce({ data: [{ id: 'old', items: [] }], nextCursor: 'next' })
            .mockResolvedValueOnce({ data: [{ id: 'new', items: [] }] });
        try {
            expect((await f.root.readThread('thread', fullHistory)).turns).toEqual(
                bounded ? [{ id: 'new', items: [] }] : [{ id: 'old', items: [] }, { id: 'new', items: [] }]);
            const calls = request.mock.calls.filter(([method]) => method === 'thread/turns/list');
            expect(calls).toHaveLength(bounded ? 1 : 2);
            expect(calls[0]?.[1]).toMatchObject(bounded
                ? { sortDirection: 'desc', limit: 1, itemsView: 'full' }
                : { sortDirection: 'asc', itemsView: 'full' });
        } finally { request.mockRestore(); vi.unstubAllEnvs(); }
    });

    it('retains legacy history reads when the native thread does not support pagination', async () => {
        const f = await fixture();
        vi.stubEnv('HAPI_CODEX_LAZY_HISTORY_IDS', '*');
        const request = vi.spyOn(f.root.client, 'request');
        request.mockResolvedValueOnce({ thread: { id: 'thread' } })
            .mockResolvedValueOnce({ thread: { id: 'thread', turns: [{ id: 'old', items: [] }] } });
        try {
            expect((await f.root.readThread()).turns).toEqual([{ id: 'old', items: [] }]);
            expect(request).toHaveBeenLastCalledWith('thread/read', { threadId: 'thread', includeTurns: true });
        } finally { request.mockRestore(); vi.unstubAllEnvs(); }
    });

    it.each([true, false])('preserves initial subscription and child discovery; selected root: %s', async selected => {
        const f = await fixture();
        vi.stubEnv('HAPI_CODEX_LAZY_HISTORY_IDS', selected ? 'thread' : 'other');
        const request = vi.spyOn(f.root.client, 'request');
        try {
            await f.root.bind('thread', {}, true);
            expect(request).toHaveBeenCalledWith('thread/resume', { threadId: 'thread' });
            expect(request.mock.calls.some(([method]) => method === 'thread/list')).toBe(true);
        } finally { request.mockRestore(); vi.unstubAllEnvs(); }
    });

    it('restores loaded child subscriptions, pending questions and live events after a lazy-root reconnect', async () => {
        const f = await fixture();
        vi.stubEnv('HAPI_CODEX_LAZY_HISTORY_IDS', 'thread');
        const question: NativeRequest = { id: 'native-question', method: 'item/tool/requestUserInput', params: {
            threadId: 'child', turnId: 'child-turn', itemId: 'question',
            questions: [{ id: 'choice', header: 'Choose', question: 'Which?', options: [{ label: 'A', description: 'A' }] }]
        } };
        const original = f.root.client.request.bind(f.root.client);
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            const p = params as Record<string, unknown> | undefined;
            if (method === 'thread/list') return { data: [{ id: 'child', parentThreadId: 'thread' }, { id: 'unloaded', parentThreadId: 'thread' }] };
            if (method === 'thread/loaded/list') return { data: ['child', 'unrelated'] };
            if (method === 'thread/read' && p?.threadId === 'child') return { thread: { id: 'child', parentThreadId: 'thread' } };
            if (method === 'thread/resume' && p?.threadId === 'child') {
                f.native.serverRequest(question);
                f.native.notify('item/completed', { threadId: 'child', turnId: 'child-turn',
                    item: { id: 'answer', type: 'agentMessage', text: 'Child still connected' } });
                return { thread: { id: 'child' } };
            }
            return original(method, params);
        });
        try {
            await f.root.activate();
            f.native.serverRequest(question);
            await vi.waitFor(() => expect(Object.keys(f.state().requests ?? {})).toHaveLength(1));
            const oldKey = Object.keys(f.state().requests!)[0];
            f.native.initialized = false; f.native.abandoned();
            await vi.waitFor(() => expect(request).toHaveBeenCalledWith('thread/resume', { threadId: 'child', excludeTurns: true }));
            await vi.waitFor(() => {
                expect(f.state().completedRequests?.[oldKey]?.status).toBe('canceled');
                expect(Object.keys(f.state().requests ?? {})).toHaveLength(1);
                expect(Object.keys(f.state().requests!)[0]).not.toBe(oldKey);
            });
            const newKey = Object.keys(f.state().requests!)[0];
            await f.rpc.get(RPC_METHODS.Permission)!({ id: newKey, approved: true, answers: { choice: ['A'] } });
            await vi.waitFor(() => expect(f.native.responses).toContainEqual({
                id: 'native-question', result: { answers: { choice: { answers: ['A'] } } }
            }));
            await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith(expect.objectContaining({
                type: 'agent-run-trace', agentId: 'child', message: expect.objectContaining({ type: 'message', message: 'Child still connected' })
            }), expect.any(String)));
            expect(request.mock.calls.some(([method, params]) => method === 'thread/resume'
                && ['unloaded', 'unrelated'].includes(String((params as Record<string, unknown>)?.threadId)))).toBe(false);
            expect(request.mock.calls.some(([method, params]) => method === 'thread/read'
                && (params as Record<string, unknown>)?.includeTurns === true
                && (params as Record<string, unknown>)?.threadId === 'child')).toBe(false);
            expect(request.mock.calls.some(([method, params]) => method === 'thread/turns/list'
                && (params as Record<string, unknown>)?.threadId === 'child')).toBe(false);
        } finally { request.mockRestore(); vi.unstubAllEnvs(); }
    });
});
describe('historical fork during generation', () => {
    it('rejects steered and unknown-status boundaries before creating a child', async () => {
        const create = vi.fn<RootHost['create']>()
        const f = await fixture({ create })
        f.native.thread.turns = [
            { id: 'earlier', status: 'completed', items: [
                { id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] },
                { id: 'u2', type: 'userMessage', clientId: 'steer' }
            ] },
            { id: 'unknown', status: 'unknown', items: [{ id: 'u3', type: 'userMessage', clientId: 'unknown' }] },
            { id: 'running', status: 'inProgress', items: [] }
        ]
        await f.root.refresh()
        await f.root.activate()
        await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ messageLocalId: 'steer' })).rejects.toThrow('first message')
        await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ messageLocalId: 'unknown' })).rejects.toThrow('completed')
        expect(create).not.toHaveBeenCalled()
    })
    it('creates a child before a completed turn without interrupting the active source', async () => {
        const initialSettings = vi.fn(async () => {})
        const create = vi.fn<RootHost['create']>(async () => ({ threadId: 'child',
            session: { sessionId: 'child-session' }, initialSettings }) as unknown as SharedCodexRoot)
        const f = await fixture({ create })
        f.native.thread.turns = [
            { id: 'earlier', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'local-earlier' }] },
            { id: 'running', status: 'inProgress', items: [{ id: 'u2', type: 'userMessage', clientId: 'local-running' }] }
        ]
        await f.root.refresh()
        await f.root.activate()
        const request = vi.spyOn(f.root.client, 'request')
        const fork = f.rpc.get(RPC_METHODS.ForkConversation)!
        await expect(fork({ messageLocalId: 'local-earlier' })).resolves.toEqual({ nativeSessionId: 'child', sessionId: 'child-session' })
        expect(create).toHaveBeenCalledWith('thread/fork', expect.objectContaining({ threadId: 'thread', beforeTurnId: 'earlier' }), f.root)
        expect(f.state().steeringActive).toBe(true)
        expect(request.mock.calls.some(([method]) => method === 'turn/interrupt')).toBe(false)
        await expect(fork({})).rejects.toThrow('busy')
        await expect(fork({ messageLocalId: 'local-running' })).rejects.toThrow('completed')
        expect(create).toHaveBeenCalledTimes(1)
    })
})

describe('compaction delivery confirmation', () => {
    async function compactBatch() {
        const f = await fixture();
        await f.root.activate();
        f.submit('BATCH-A', 'original-A');
        await vi.waitFor(() => expect(f.native.queue).toHaveLength(1));
        f.submit('BATCH-B', 'original-B');
        await vi.waitFor(() => expect(f.native.queue[0]?.input).toEqual([
            { type: 'text', text: 'BATCH-A' }, { type: 'text', text: 'BATCH-B' }
        ]));
        const submission = structuredClone(f.native.queue[0]);
        f.native.notify('thread/queue/changed', { threadId: 'thread' });
        await f.drain();
        expect(f.uncertain).not.toHaveBeenCalled();
        f.native.queue = [];
        f.native.notify('thread/queue/changed', { threadId: 'thread' });
        const turn = { id: 'batch-turn', status: 'inProgress', items: [] };
        f.native.thread.turns.push(turn);
        f.native.notify('turn/started', { threadId: 'thread', turn });
        f.native.notify('item/started', { threadId: 'thread', turnId: turn.id,
            item: { id: 'batch-compact', type: 'contextCompaction' } });
        await f.drain();
        expect(f.state().codexCompactionPendingMessageIds).toEqual(['original-A', 'original-B']);
        expect(f.consumed).not.toHaveBeenCalled();
        return { f, submission, turn };
    }

    it('tracks every original batch member during compaction until native acceptance', async () => {
        const { f, submission, turn } = await compactBatch();
        f.native.notify('item/started', { threadId: 'thread', turnId: turn.id,
            item: { id: 'batch-user', type: 'userMessage', clientId: submission.clientUserMessageId, content: submission.input } });
        await f.drain();
        expect(f.consumed).toHaveBeenCalledExactlyOnceWith(['original-A', 'original-B'], { steered: undefined });
        expect(f.state().codexCompactionPendingMessageIds).toEqual([]);
        expect(f.native.queue).toEqual([]);
    });

    it.each(['completed', 'interrupted', 'failed'])('keeps an unaccepted batch uncertain after a %s compaction turn', async status => {
        const { f, turn } = await compactBatch();
        turn.status = status;
        f.native.notify('turn/completed', { threadId: 'thread', turn });
        await f.drain();
        expect(f.state().codexCompactionPendingMessageIds).toEqual([]);
        expect(f.consumed).not.toHaveBeenCalled();
        const ledger = await f.ledger();
        expect(ledger.entries['original-A'].state).toBe('unknown');
        expect(ledger.entries['original-B'].state).toBe('unknown');
        expect(f.native.queue).toEqual([]);
    });

    it('does not turn uncertainty discovered by a cold snapshot into live compaction evidence', async () => {
        const f = await fixture();
        f.native.queue = [{ id: 'old-native', clientUserMessageId: 'old', input: [] }];
        await f.root.refresh();
        f.native.queue = [];
        await f.root.refresh();
        expect(f.uncertain).toHaveBeenCalledWith(['old']);
        f.native.thread.turns.push({ id: 'later', status: 'inProgress', items: [] });
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'later' } });
        f.native.notify('item/started', { threadId: 'thread', turnId: 'later', item: { id: 'c', type: 'contextCompaction' } });
        await f.drain();
        expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: [] });
    });

    it('reports only freshly dequeued input as waiting, without acknowledging or replaying it', async () => {
        const f = await fixture();
        const request = vi.spyOn(f.root.client, 'request');
        const turn = await startCompaction(f);
        await vi.waitFor(() => expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: ['input'] }));
        expect(f.consumed).not.toHaveBeenCalled();
        expect(request.mock.calls.some(([method]) => method === 'thread/queue/add')).toBe(false);
        f.native.notify('item/started', { threadId: 'thread', turnId: turn.id,
            item: { id: 'user', type: 'userMessage', clientId: 'input', content: [] } });
        await vi.waitFor(() => expect(f.consumed).toHaveBeenCalledWith(['input'], { steered: undefined }));
        expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: [] });
    });

    it.each(['completed', 'interrupted', 'failed'])('restores uncertainty when the turn is %s without consumption', async status => {
        const f = await fixture();
        const turn = await startCompaction(f);
        await vi.waitFor(() => expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: ['input'] }));
        turn.status = status;
        f.native.notify('turn/completed', { threadId: 'thread', turn });
        await vi.waitFor(() => expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: [] }));
        expect(f.consumed).not.toHaveBeenCalled();
        await startCompaction(f, 'next', 'next-turn');
        await vi.waitFor(() => expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: ['next'] }));
    });

    it('withdraws waiting at compaction completion and ignores child and stale turn events', async () => {
        const f = await fixture();
        const turn = await startCompaction(f);
        await vi.waitFor(() => expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: ['input'] }));
        for (const [threadId, turnId] of [['child', turn.id], ['thread', 'stale']]) {
            f.native.notify('item/completed', { threadId, turnId, item: { id: 'other', type: 'contextCompaction' } });
        }
        await f.drain();
        expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: ['input'] });
        f.native.notify('item/completed', { threadId: 'thread', turnId: turn.id, item: { id: 'compact', type: 'contextCompaction' } });
        await vi.waitFor(() => expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: [] }));
        expect(f.consumed).not.toHaveBeenCalled();
    });

    it('does not keep waiting after native disconnect or stopping', async () => {
        const f = await fixture();
        await startCompaction(f);
        await vi.waitFor(() => expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: ['input'] }));
        f.native.initialized = false;
        f.native.abandoned();
        expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: [] });
        await vi.waitFor(() => expect(f.native.initialized).toBe(true));
        await f.root.refresh();
        expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: [] });
        f.root.stopAccepting();
        expect(f.state()).toMatchObject({ codexCompactionPendingMessageIds: [] });
    });
});

async function completePlan(f: Awaited<ReturnType<typeof fixture>>, status = 'completed') {
    await f.root.applySettings({ collaborationMode: 'plan' });
    const turn = { id: 'plan-turn', status: 'inProgress', items: [{ id: 'plan-item', type: 'plan', text: '# Implement me' }] };
    f.native.thread.turns.push(turn);
    f.native.notify('turn/started', { threadId: 'thread', turn: { id: turn.id } });
    f.native.notify('item/completed', { threadId: 'thread', turnId: turn.id, item: turn.items[0] });
    expect(f.state().codexPlanProposalId).toBeNull();
    turn.status = status;
    f.native.notify('turn/completed', { threadId: 'thread', turn: { id: turn.id, status } });
    await vi.waitFor(() => expect(f.send).toHaveBeenCalledWith(expect.objectContaining({ name: 'ExitPlanMode' }), expect.any(String)));
    return codexPlanProposalId('thread', turn.id, 'plan-item');
}

it('keeps the active round measurable when only the hub reconnects', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(1_000_000);
            const f = await fixture();
            await f.root.activate();
            const settled = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await f.drain(); };
            f.native.notify('thread/tokenUsage/updated', { threadId: 'thread', tokenUsage: { total: { output_tokens: 100 } } });
            vi.setSystemTime(1_001_000);
            await f.drain();
            f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
            vi.setSystemTime(1_002_000);
            await f.drain();
            // Hub-only reconnect: the native turn keeps running without a new
            // turn/started, so the active round's ledger identity, baseline
            // and windows must survive the replay.
            f.reconnect();
            await settled();
            f.native.notify('thread/tokenUsage/updated', { threadId: 'thread', tokenUsage: { total: { output_tokens: 160 } } });
            vi.setSystemTime(1_003_000);
            await f.drain();
            f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } });
            vi.setSystemTime(1_004_000);
            await f.drain();
            expect(f.send.mock.calls.map(([body]) => body).filter(body => body.type === 'turn_duration')).toEqual([
                expect.objectContaining({ durationMs: 2_000, generationMs: 2_000, generationOutputTokens: 60 })
            ]);
        } finally { vi.useRealTimers(); }
    });

    it('keeps timing approval waits out of generation after a reconnect', async () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(1_000_000);
            const f = await fixture();
            await f.root.activate();
            const settled = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await f.drain(); };
            f.native.notify('thread/tokenUsage/updated', { threadId: 'thread', tokenUsage: { total: { output_tokens: 100 } } });
            vi.setSystemTime(1_001_000);
            await f.drain();
            // App-server reconnect: the re-armed permissions must keep the
            // host's user-wait hook, or approval waits count as generation.
            await (f.root as unknown as { reconnect(): Promise<void> }).reconnect();
            f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
            vi.setSystemTime(1_002_000);
            await f.drain();
            const question: NativeRequest = { id: 'native-question', method: 'item/tool/requestUserInput', params: {
                threadId: 'thread', turnId: 'turn', itemId: 'question',
                questions: [{ id: 'choice', header: 'Choose', question: 'Which?', options: [{ label: 'A', description: 'A' }] }]
            } };
            vi.setSystemTime(1_003_000);
            f.native.serverRequest(question);
            for (let i = 0; i < 200 && Object.keys(f.state().requests ?? {}).length === 0; i++) await Promise.resolve();
            await f.drain();
            const key = Object.keys(f.state().requests!)[0];
            expect(key, 'approval surfaced after reconnect').toBeTruthy();
            vi.setSystemTime(1_003_500);
            await f.rpc.get(RPC_METHODS.Permission)!({ id: key, approved: true, answers: { choice: ['A'] } });
            await settled();
            f.native.notify('thread/tokenUsage/updated', { threadId: 'thread', tokenUsage: { total: { output_tokens: 160 } } });
            vi.setSystemTime(1_004_000);
            await f.drain();
            f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } });
            vi.setSystemTime(1_005_000);
            await f.drain();
            // 3 s round with a 0.5 s wait for the user: 2.5 s of generation.
            expect(f.send.mock.calls.map(([body]) => body).filter(body => body.type === 'turn_duration')).toEqual([
                expect.objectContaining({ durationMs: 3_000, generationMs: 2_500, generationOutputTokens: 60 })
            ]);
        } finally { vi.useRealTimers(); }
    });

describe('desktop controls', () => {
    const windowsDesktop = { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} };

    it('keeps Mac previews and settings independent from Windows project controls', async () => {
        const f = await fixture({ attached: true, desktop: 'view', preview: {
            model: 'preview-only', reasoningEffort: 'max', serviceTier: 'priority', updatedAt: 1
        } });
        await f.root.activate();
        Object.assign(f.native.thread, { reasoningEffort: 'high' });
        await f.root.pollDesktop();
        expect(vi.mocked(f.session.keepAlive).mock.lastCall?.[2]).not.toHaveProperty('model', 'preview-only');
        expect(f.state()).not.toHaveProperty('codexSessionTokens');
        const native = f.root.client.request.bind(f.root.client);
        const busy = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'thread/resume') throw new Error('thread already has an active writer');
            return native(method, params);
        });
        f.submit('hello', 'queued-mobile');
        await vi.waitFor(() => expect(f.native.queue).toHaveLength(1));
        await expect(f.rpc.get(RPC_METHODS.SetSessionConfig)!({ collaborationMode: 'plan' }))
            .rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        expect(busy.mock.calls.filter(([method]) => method === 'thread/resume')).toHaveLength(1);
    });

    it('reports the Windows root preview without acquiring a writer and follows effort changes even at the same timestamp', async () => {
        const f = await fixture({ attached: true, desktop: 'view', windowsDesktop, preview: {
            model: 'gpt-6.3-astra', reasoningEffort: 'max', updatedAt: 1,
            permissionMode: 'yolo', serviceTier: 'priority', collaborationMode: { mode: 'plan' }
        } });
        const request = vi.spyOn(f.root.client, 'request');
        await f.root.activate();
        const report = () => vi.mocked(f.session.keepAlive).mock.lastCall?.[2];
        expect(report()).toEqual({ model: 'gpt-6.3-astra', modelReasoningEffort: 'max', serviceTier: 'fast' });
        Object.assign(f.native.thread, { reasoningEffort: 'high' });
        await f.root.pollDesktop();
        expect(report()?.modelReasoningEffort).toBe('high');
        Object.assign(f.native.thread, { model: 'other', reasoningEffort: null, updatedAt: 2 });
        await f.root.pollDesktop();
        expect(report()).toEqual({ model: 'other', modelReasoningEffort: null, serviceTier: 'fast' });
        expect(request.mock.calls.some(([method]) => ['thread/resume', 'thread/settings/update'].includes(method))).toBe(false);
    });

    it('rechecks Windows ownership on an explicit mode choice in queue, with no deferred setting or duplicated input', async () => {
        const f = await fixture({ attached: true, desktop: 'view', windowsDesktop, preview: { model: 'mock', reasoningEffort: 'max' } });
        await f.root.activate();
        let busy = true;
        const original = f.root.client.request.bind(f.root.client);
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'thread/resume' && busy) throw new Error('thread already has an active writer');
            return original(method, params);
        });
        f.submit('hello', 'queued-mobile');
        await vi.waitFor(() => expect(f.native.queue).toHaveLength(1));
        expect(f.root.desktopMode).toBe('queue');
        f.native.queue = [];
        Object.assign(f.native.thread, { reasoningEffort: 'ultra' });
        await f.root.refresh();
        expect(vi.mocked(f.session.keepAlive).mock.lastCall?.[2]?.modelReasoningEffort).toBe('ultra');
        const setConfig = f.rpc.get(RPC_METHODS.SetSessionConfig)!;
        await expect(setConfig({ collaborationMode: 'plan' })).rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        expect(f.root.desktopMode).toBe('queue');
        busy = false;
        await expect(setConfig({ collaborationMode: 'plan', permissionMode: 'yolo' }))
            .rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        await f.root.pollDesktop();
        expect(request.mock.calls.filter(([method]) => method === 'thread/resume')).toHaveLength(2);
        expect(request.mock.calls.some(([method]) => method === 'thread/settings/update')).toBe(false);
        Object.assign(f.root.client, { settings: { model: 'fresh', effort: 'max' } });
        await expect(setConfig({ collaborationMode: 'plan' })).resolves.toMatchObject({
            applied: { collaborationMode: 'plan', model: 'fresh', modelReasoningEffort: 'max' }
        });
        expect(f.root.desktopMode).toBe('background');
        await f.root.refresh();
        expect(vi.mocked(f.session.keepAlive).mock.lastCall?.[2]).toMatchObject({ model: 'fresh', modelReasoningEffort: 'max' });
        expect(request.mock.calls.filter(([method]) => method === 'thread/settings/update')).toEqual([
            ['thread/settings/update', { threadId: 'thread', collaborationMode: {
                mode: 'plan', settings: { model: 'fresh', reasoning_effort: 'max', developer_instructions: null }
            } }]
        ]);
        expect(request.mock.calls.filter(([method]) => method === 'thread/queue/add')).toHaveLength(1);
    });

    it('ignores a slow Windows desktop poll when a newer native settings notification arrived during the read', async () => {
        const f = await fixture({ attached: true, desktop: 'view', windowsDesktop,
            preview: { model: 'astra', reasoningEffort: 'low', updatedAt: 1 } });
        await f.root.activate();
        const original = f.root.client.request.bind(f.root.client);
        vi.spyOn(f.root.client, 'request').mockImplementationOnce(async (method, params) => {
            const stale = await original(method, params);
            f.native.notify('thread/settings/updated', { threadId: 'thread', threadSettings: { model: 'astra', effort: 'max' } });
            return stale;
        });
        await f.root.pollDesktop();
        await f.drain();
        expect(vi.mocked(f.session.keepAlive).mock.lastCall?.[2]).toMatchObject({ model: 'astra', modelReasoningEffort: 'max' });
    });

    it('resumes on the first setting, renews the hold while viewed, and releases after input', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const f = await fixture({ attached: true, desktop: 'view' });
        const request = vi.spyOn(f.root.client, 'request');
        await f.root.activate();
        const keepWatching = f.rpc.get(RPC_METHODS.WatchCodexDesktop)!;
        const setConfig = f.rpc.get(RPC_METHODS.SetSessionConfig)!;
        await keepWatching({});
        expect(request).not.toHaveBeenCalledWith('thread/resume', expect.anything());

        await expect(setConfig({ collaborationMode: 'plan' })).resolves.toMatchObject({ applied: { collaborationMode: 'plan' } });
        expect(request).toHaveBeenCalledWith('thread/resume', { threadId: 'thread', excludeTurns: true });
        expect(request).toHaveBeenCalledWith('thread/settings/update', expect.objectContaining({
            collaborationMode: { mode: 'plan', settings: { model: 'mock', reasoning_effort: null, developer_instructions: null } }
        }));
        expect(f.root.desktopMode).toBe('background');

        const selectedAt = Date.now();
        for (const elapsed of [20_000, 40_000, 60_000, 80_000, 100_000, 120_000]) {
            vi.setSystemTime(selectedAt + elapsed);
            await keepWatching({});
            expect(await f.root.canReleaseDesktop()).toBe(false);
        }
        f.submit('hello', 'mobile-input');
        await vi.waitFor(() => expect(f.native.queue).toHaveLength(1));
        vi.setSystemTime(selectedAt + 121_000);
        expect(await f.root.canReleaseDesktop()).toBe(false);
        f.native.queue = [];
        const turn = { id: 'next-turn', status: 'inProgress', items: [] };
        f.native.thread.turns.push(turn);
        f.native.notify('turn/started', { threadId: 'thread', turn });
        f.native.notify('item/started', { threadId: 'thread', turnId: turn.id,
            item: { id: 'user', type: 'userMessage', clientId: 'mobile-input', content: [] } });
        await vi.waitFor(() => expect(f.consumed).toHaveBeenCalledWith(['mobile-input'], { steered: undefined }));
        expect(await f.root.canReleaseDesktop()).toBe(false);
        turn.status = 'completed';
        f.native.notify('turn/completed', { threadId: 'thread', turn });
        await f.drain();
        expect(await f.root.canReleaseDesktop()).toBe(true);
    });

    it('reads Windows tier-only changes and late usage without taking the writer or replaying history', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-win-meter-'));
        const path = join(directory, 'rollout.jsonl');
        const line = (payload: object) => JSON.stringify({ type: 'event_msg', payload }) + '\n';
        const applied = (tier: string, thread_id = 'thread', model = 'astra') => line({
            type: 'thread_settings_applied', thread_id, thread_settings: { model, model_provider_id: 'p', service_tier: tier }
        });
        const count = (input: number, output: number) => ({
            input_tokens: input, output_tokens: output, cached_input_tokens: 25, reasoning_output_tokens: 4,
            total_tokens: input + output
        });
        const update = JSON.stringify({ type: 'token_usage_record', payload: {
            thread_id: 'thread', turn_id: 'latest', response_id: 'r1', usage: count(200, 40),
            turn_token_usage: count(200, 40), thread_token_usage: count(500, 60)
        } }) + '\n';
        await writeFile(path, JSON.stringify({ type: 'session_meta', payload: { id: 'thread' } }) + '\n'
            + applied('priority') + line({ type: 'task_started', turn_id: 'latest' }));
        const f = await fixture({ attached: true, desktop: 'view', directory,
            windowsDesktop: { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} },
            preview: { model: 'astra', modelProvider: 'p', reasoningEffort: 'max', updatedAt: 1, path },
            turns: [{ id: 'latest', status: 'completed', items: [] }] });
        await f.root.activate();
        const report = () => vi.mocked(f.session.keepAlive).mock.lastCall?.[2];
        expect(report()).toEqual({ model: 'astra', modelReasoningEffort: 'max', serviceTier: 'fast' });
        const request = vi.spyOn(f.root.client, 'request');
        await appendFile(path, applied('default') + applied('priority', 'child') + update + update
            + line({ type: 'token_count', info: { last_token_usage: count(200, 40), model_context_window: 1234 } })
            + line({ type: 'task_complete', turn_id: 'latest', duration_ms: 256 }));
        await f.root.pollDesktop();
        expect(report()?.serviceTier).toBe('standard');
        expect(f.state().codexTurnUsage).toMatchObject({
            turnId: 'latest', input: 200, output: 40, cached: 25, reasoning: 4, calls: 1, finished: true
        });
        expect(f.state().codexSessionTokens).toBe(560);
        expect(f.state().codexContextUsage).toMatchObject({ contextSize: 240, cacheRead: 25, contextWindow: 1234 });
        const writes = f.updateState.mock.calls.length;
        await f.root.pollDesktop();
        expect(f.updateState.mock.calls.length).toBe(writes);
        await appendFile(path, applied('priority', 'thread', 'other-model'));
        await f.root.pollDesktop();
        expect(report()?.serviceTier).toBeNull();
        await appendFile(path, applied('priority'));
        await f.root.pollDesktop();
        expect(report()?.serviceTier).toBe('fast');
        Object.assign(f.native.thread, { modelProvider: 'different' });
        await f.root.pollDesktop();
        expect(report()?.serviceTier).toBeNull();
        expect(request.mock.calls.every(([method, params]) => method === 'thread/read'
            && (params as { includeTurns?: boolean }).includeTurns === false)).toBe(true);
    });

    it('refuses unsupported Windows priority even when the native settings RPC would accept the override', async () => {
        const f = await fixture({ attached: true, desktop: 'view',
            windowsDesktop: { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} } });
        await f.root.activate();
        const request = vi.spyOn(f.root.client, 'request');
        vi.spyOn(f.root.client, 'listModels').mockResolvedValue({ data: [{ id: 'mock', serviceTiers: [] }] });
        await expect(f.rpc.get(RPC_METHODS.SetSessionConfig)!({ serviceTier: 'fast' }))
            .rejects.toMatchObject({ code: 'operation_rejected' });
        expect(request.mock.calls.some(([m]) => m === 'thread/settings/update')).toBe(false);
    });

    it('bounds an unused Windows setting hold independently of repeated foreground watches', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const f = await fixture({ attached: true, desktop: 'view',
            windowsDesktop: { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} } });
        await f.root.activate();
        await f.rpc.get(RPC_METHODS.SetSessionConfig)!({ serviceTier: 'fast' });
        const start = Date.now();
        for (const delta of [20_000, 40_000, 45_000, 138_000]) {
            vi.setSystemTime(start + delta);
            await f.rpc.get(RPC_METHODS.WatchCodexDesktop)!({});
            expect(f.root.desktopViewExpired).toBe(false);
            expect(await f.root.canReleaseDesktop()).toBe(delta >= 45_000);
        }
    });

    it('releases an idle settings writer when the foreground lease expires', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        const idle = await fixture({ attached: true, desktop: 'view' });
        await idle.root.activate();
        await idle.rpc.get(RPC_METHODS.SetSessionConfig)!({ serviceTier: 'fast' });
        vi.setSystemTime(Date.now() + 45_000);
        expect(await idle.root.canReleaseDesktop()).toBe(true);
    });

    it('keeps a refused setting out of the queue and permits a later retry', async () => {
        const f = await fixture({ attached: true, desktop: 'view' });
        await f.root.activate();
        const native = f.root.client.request.bind(f.root.client);
        let busy = true;
        const request = vi.spyOn(f.root.client, 'request').mockImplementation((method, params) => {
            if (method === 'thread/resume' && busy) return Promise.reject(new Error('thread already has an active writer'));
            return native(method, params);
        });
        const setConfig = f.rpc.get(RPC_METHODS.SetSessionConfig)!;
        await expect(setConfig({ model: 'another' })).rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        expect(f.root.desktopMode).toBe('view');
        expect(request.mock.calls.some(([method]) => method === 'thread/settings/update')).toBe(false);
        busy = false;
        await expect(setConfig({ model: 'another' })).resolves.toMatchObject({ applied: { model: 'another' } });
    });

    it('rejects a changed native permission before sending', async () => {
        const f = await fixture({ attached: true, desktop: 'view' });
        await f.root.activate();
        const native = f.root.client.request.bind(f.root.client);
        vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            const result = await native(method, params);
            return method === 'thread/resume'
                ? { ...result as Record<string, unknown>, sandbox: { type: 'workspaceWrite' }, approvalPolicy: 'on-request', approvalsReviewer: 'user' }
                : result;
        });
        const verify = f.rpc.get(RPC_METHODS.CheckCodexDesktopPermission)!;
        await expect(verify({ permissionMode: 'read-only' })).rejects.toMatchObject({ code: 'desktop_permission_changed' });
        await expect(verify({ permissionMode: 'default' })).resolves.toEqual({ permissionMode: 'default' });
        expect(f.native.queue).toHaveLength(0);
    });
});

describe('shared permission modes', () => {
    it('switches native auto-review on and back to the human reviewer', async () => {
        const f = await fixture();
        expect((await f.root.applySettings({ permissionMode: 'autoReview' })).applied.permissionMode).toBe('autoReview');
        expect(f.root.client).toMatchObject({ settings: { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandboxPolicy: { type: 'workspaceWrite' } } });
        expect((await f.root.applySettings({ permissionMode: 'default' })).applied.permissionMode).toBe('default');
        expect(f.root.client).toMatchObject({ settings: { approvalsReviewer: 'user' } });
    });
});

describe('shared plan actions', () => {
    it('allows the Hub retry callback to resubmit input after a failed preflight read', async () => {
        const f = await fixture();
        await f.root.activate();
        const original = f.root.client.request.bind(f.root.client);
        let failLookup = true;
        vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'thread/queue/list' && failLookup) {
                failLookup = false;
                throw new Error('preflight read failed');
            }
            return original(method, params);
        });
        f.submit('retry me', 'retry-id');
        await vi.waitFor(() => expect(f.events).toHaveBeenCalledWith({
            type: 'message', message: expect.stringContaining('preflight read failed')
        }));
        expect(f.native.queue).toHaveLength(0);
        await expect(f.retry('retry-id')).resolves.toBe(true);
        f.submit('retry me', 'retry-id');
        await vi.waitFor(() => expect(f.native.queue).toHaveLength(1));
        await expect(f.retry('retry-id')).resolves.toBe(false);
    });

    it('applies remote change_title as metadata.name then lets native terminal rename win', async () => {
        const f = await fixture();
        const item = { id: 'title', type: 'mcpToolCall', server: 'hapi', tool: 'change_title',
            arguments: { title: 'Remote title' }, status: 'completed', result: { content: [], isError: false } };
        f.native.notify('item/completed', { threadId: 'thread', turnId: 'turn', item });
        await vi.waitFor(() => expect(f.metadata().name).toBe('Remote title'));
        f.native.notify('thread/name/updated', { threadId: 'thread', threadName: 'Terminal title' });
        await vi.waitFor(() => expect(f.metadata().name).toBe('Terminal title'));
        await f.root.refresh();
        expect(f.metadata().name).toBe('Terminal title');
    });

    it('preserves content while native turns, mode changes and disconnects withdraw controls', async () => {
        const f = await fixture();
        const id = await completePlan(f);
        expect(f.state().codexPlanProposalId).toBe(id);
        expect(f.state().requests).toEqual({});
        await f.root.applySettings({ collaborationMode: 'default' });
        expect(f.state().codexPlanProposalId).toBeNull();
        await f.root.applySettings({ collaborationMode: 'plan' });
        expect(f.state().codexPlanProposalId).toBe(id);
        f.native.initialized = false; f.native.abandoned();
        expect(f.state().codexPlanProposalId).toBeNull();
        await vi.waitFor(() => expect(f.state().codexPlanProposalId).toBe(id));
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'new' } });
        f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'plan-turn', status: 'completed' } });
        expect(f.state().codexPlanProposalId).toBeNull();
        expect(f.send.mock.calls.some(([message]) => message.input?.plan === '# Implement me')).toBe(true);
    });

    it.each(['failed', 'interrupted'])('does not offer a proposal from a %s turn', async status => {
        const f = await fixture();
        await completePlan(f, status);
        await f.root.refresh();
        expect(f.state().codexPlanProposalId).toBeNull();
    });

    it('uses only the latest root turn when replaying history', async () => {
        const f = await fixture();
        const id = await completePlan(f);
        f.reconnect();
        await f.root.refresh();
        await vi.waitFor(() => expect(f.state().codexPlanProposalId).toBe(id));
        f.native.thread.turns.push({ id: 'new', status: 'completed', items: [] });
        await f.root.refresh();
        expect(f.state().codexPlanProposalId).toBeNull();
        f.native.notify('item/completed', { threadId: 'child', turnId: 'child-turn', item: { id: 'p', type: 'plan', text: 'child' } });
        expect(f.state().codexPlanProposalId).toBeNull();
    });

    it('switches mode and submits once across repeated Web actions and lost replies', async () => {
        const f = await fixture();
        await f.root.activate();
        const id = await completePlan(f);
        const action = () => f.rpc.get(RPC_METHODS.ImplementCodexPlan)!({ planId: id });
        const request = vi.spyOn(f.root.client, 'request');
        expect(await Promise.all([action(), action()])).toEqual([{ ok: true }, { ok: true }]);
        f.reconnect();
        expect(await action()).toEqual({ ok: true });
        expect(request.mock.calls.filter(([method]) => method === 'thread/queue/add')).toHaveLength(1);
        const settingsIndex = request.mock.calls.findIndex(([method]) => method === 'thread/settings/update');
        const queueIndex = request.mock.calls.findIndex(([method]) => method === 'thread/queue/add');
        expect(settingsIndex).toBeLessThan(queueIndex);
        expect(request.mock.calls[settingsIndex][1]).toMatchObject({ collaborationMode: { mode: 'default' } });
        expect(f.native.queue[0]).toMatchObject({ input: [{ type: 'text', text: 'Implement the plan.' }] });
        expect(f.state().codexPlanProposalId).toBeNull();
    });

    it('does not let a slow history snapshot resurrect a plan after native continuation', async () => {
        const f = await fixture();
        await completePlan(f);
        const request = f.root.client.request.bind(f.root.client);
        let release!: () => void;
        const blocked = new Promise<void>(resolve => { release = resolve; });
        let reading!: () => void;
        const started = new Promise<void>(resolve => { reading = resolve; });
        vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            const result = await request(method, params);
            if (method === 'thread/read' && (params as { includeTurns?: boolean }).includeTurns) {
                reading(); await blocked;
            }
            return result;
        });
        const refresh = f.root.refresh();
        await started;
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'terminal-continued' } });
        release(); await refresh;
        expect(f.state().codexPlanProposalId).toBeNull();
    });

    it('does not change mode when native input appears during the action preflight', async () => {
        const f = await fixture();
        await f.root.activate();
        const id = await completePlan(f);
        const request = f.root.client.request.bind(f.root.client);
        const spy = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            const result = await request(method, params);
            if (method === 'thread/queue/list') f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'terminal' } });
            return result;
        });
        expect(await f.rpc.get(RPC_METHODS.ImplementCodexPlan)!({ planId: id })).toMatchObject({ ok: false, code: 'stale_plan' });
        expect(spy.mock.calls.some(([method]) => method === 'thread/settings/update')).toBe(false);
        expect(f.native.queue).toHaveLength(0);
    });

    it('rejects stale proposals and native activity arriving during the mode switch', async () => {
        const f = await fixture();
        await f.root.activate();
        const id = await completePlan(f);
        const action = (planId = id) => f.rpc.get(RPC_METHODS.ImplementCodexPlan)!({ planId });
        expect(await action('old')).toMatchObject({ ok: false, code: 'stale_plan' });
        const request = f.root.client.request.bind(f.root.client);
        vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            const result = await request(method, params);
            if (method === 'thread/settings/update') f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'terminal' } });
            return result;
        });
        expect(await action()).toMatchObject({ ok: false, code: 'stale_plan' });
        expect(f.native.queue).toHaveLength(0);
    });

    it('does not resend an implementation with an unknown queue outcome', async () => {
        const f = await fixture();
        await f.root.activate();
        const id = await completePlan(f);
        const request = f.root.client.request.bind(f.root.client);
        const spy = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            const result = await request(method, params);
            // An invalid response schema leaves delivery indeterminate even after acceptance.
            return method === 'thread/queue/add' ? {} : result;
        });
        const action = () => f.rpc.get(RPC_METHODS.ImplementCodexPlan)!({ planId: id });
        expect(await action()).toMatchObject({ ok: false, code: 'indeterminate' });
        f.native.queue = []; // Absence is not proof of cancellation or delivery.
        expect(await action()).toMatchObject({ ok: false, code: 'indeterminate' });
        expect(spy.mock.calls.filter(([method]) => method === 'thread/queue/add')).toHaveLength(1);
    });
});

describe('shared steering availability', () => {
    it('leaves the Windows queue intact when a steer crosses a turn or has no target', async () => {
        const f = await fixture({ attached: true, desktop: 'background',
            windowsDesktop: { source: { home: 'fixture', binary: 'codex.exe' }, authorize: async () => {} },
            turns: [{ id: 'B', status: 'inProgress', items: [] }] });
        await f.root.activate();
        const original = f.root.client.request.bind(f.root.client);
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) =>
            method === 'turn/steer' ? {} as never : original(method, params));
        await f.root.client.request('thread/queue/add', { clientUserMessageId: 'one', input: [{ type: 'text', text: 'hi' }] });
        const steer = f.rpc.get(RPC_METHODS.SteerQueuedMessage)!;
        for (const expectedTurnId of ['A', undefined]) {
            await expect(steer({ localId: 'one', expectedTurnId })).resolves.toMatchObject({ steered: false });
        }
        expect(f.native.queue).toHaveLength(1);
        expect(request.mock.calls.some(([method]) => method === 'thread/queue/delete' || method === 'turn/steer')).toBe(false);
        await expect(steer({ localId: 'one', expectedTurnId: 'B' })).resolves.toMatchObject({ steered: true });
        expect(request).toHaveBeenCalledWith('turn/steer', expect.objectContaining({ threadId: 'thread', expectedTurnId: 'B' }));
    });

    it('keeps idle sessions online without polling usage or publishing agent-state updates', async () => {
        const f = await fixture();
        const requests = vi.spyOn(f.root.client, 'request');
        const heartbeat = vi.spyOn(f.root.session, 'keepAlive');
        const updates = f.updateState.mock.calls.length;
        vi.useFakeTimers();

        await f.root.activate();
        await vi.advanceTimersByTimeAsync(5 * 60_000);

        expect(heartbeat).toHaveBeenCalled();
        expect(requests).not.toHaveBeenCalled();
        expect(f.updateState).toHaveBeenCalledTimes(updates);
    });

    it('publishes root turn transitions, ignores child turns, and clears on shutdown', async () => {
        const f = await fixture();
        expect(f.state().steeringActive).toBe(false);
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'turn' } });
        expect(f.state().steeringActive).toBe(true);
        f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'old-turn' } });
        expect(f.state().steeringActive).toBe(true);
        f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'turn', status: 'completed' } });
        expect(f.state().steeringActive).toBe(false);
        f.native.notify('turn/started', { threadId: 'child', turn: { id: 'child-turn' } });
        expect(f.state().steeringActive).toBe(false);
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'next' } });
        f.root.stopAccepting();
        expect(f.state().steeringActive).toBe(false);
    });

    it('reconciles native and Hub reconnects without publishing on every refresh', async () => {
        const f = await fixture();
        const updates = f.updateState.mock.calls.length;
        await f.root.refresh(); await f.root.refresh();
        expect(f.updateState).toHaveBeenCalledTimes(updates);
        f.native.thread.turns = [{ id: 'busy', status: 'inProgress', items: [] }];
        f.reconnect();
        await vi.waitFor(() => expect(f.state().steeringActive).toBe(true));
        f.native.initialized = false; f.native.abandoned();
        expect(f.state().steeringActive).toBe(false);
        await vi.waitFor(() => expect(f.state().steeringActive).toBe(true));
        f.native.thread.turns = [{ id: 'busy', status: 'completed', items: [] }];
        f.reconnect();
        await vi.waitFor(() => expect(f.state().steeringActive).toBe(false));
    });

    it('ends the shared root on hub-archived metadata (#1911 C2 / AC6)', async () => {
        const end = vi.fn<RootHost['end']>(async () => {});
        const f = await fixture({ end });
        await f.root.activate();
        expect(f.hubArchivedListenerCount()).toBe(1);
        f.emitHubArchived();
        await vi.waitFor(() => expect(end).toHaveBeenCalledTimes(1));
        expect(end.mock.calls[0]?.[0]).toBe(f.root);
    });

    it('ends when hubArchived was latched before activate (production order, #1911 AC6)', async () => {
        // Bootstrap may refuse CAS / noteHubArchived before Codex bind+activate
        // registers controls — same late-listener miss as other flavors.
        const end = vi.fn<RootHost['end']>(async () => {});
        const f = await fixture({ hubArchived: true, end });
        await f.root.activate();
        await vi.waitFor(() => expect(end).toHaveBeenCalledTimes(1));
    });
});

describe('shared Codex turn interruption', () => {
    it('turn/interrupts only the active turn and leaves native queued entries intact', async () => {
        const f = await fixture();
        await f.root.activate();
        const requests: Array<{ method: string; params: unknown }> = [];
        const client = f.root.client as unknown as { request(method: string, params?: Record<string, unknown>): Promise<unknown> };
        const origRequest = client.request.bind(client);
        client.request = async (method: string, params: Record<string, unknown> = {}) => {
            requests.push({ method, params });
            if (method === 'turn/interrupt') return {};
            return origRequest(method, params);
        };

        // Drive an active native turn.
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'turn-1' } });

        // A native queued submission is pending.
        await client.request('thread/queue/add', { clientUserMessageId: 'm1', input: [{ type: 'text', text: 'hi' }] });
        expect(f.native.queue.length).toBe(1);
        requests.length = 0;

        const abort = f.rpc.get(RPC_METHODS.Abort)!;
        expect(f.state().codexActiveTurnId).toBe('turn-1');
        await expect(abort({ expectedTurnId: 'turn-1' })).resolves.toEqual({ ok: true });
        await abort({ expectedTurnId: 'turn-1' });

        // Abort must call exactly one method — turn/interrupt for the active
        // turn — and must not drain, reset or replay the native queue.
        expect(requests).toEqual([{ method: 'turn/interrupt', params: { threadId: 'thread', turnId: 'turn-1' } }]);
        expect(f.native.queue.length).toBe(1);

        f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'turn-1', status: 'interrupted' } });
        expect(f.state().codexActiveTurnId).toBeNull();
    });

    it('does not call turn/interrupt when no turn is active, and leaves the queue untouched', async () => {
        const f = await fixture();
        await f.root.activate();
        const requests: Array<{ method: string; params: unknown }> = [];
        const client = f.root.client as unknown as { request(method: string, params?: Record<string, unknown>): Promise<unknown> };
        const origRequest = client.request.bind(client);
        client.request = async (method: string, params: Record<string, unknown> = {}) => {
            requests.push({ method, params });
            if (method === 'turn/interrupt') return {};
            return origRequest(method, params);
        };

        const abort = f.rpc.get(RPC_METHODS.Abort)!;
        await expect(abort({})).rejects.toMatchObject({ code: 'turn_not_active' });

        expect(requests.filter((r) => r.method === 'turn/interrupt')).toEqual([]);
        expect(f.native.queue.length).toBe(0);
    });

    it('checks a real writer refusal again after the owner releases the thread', async () => {
        const f = await fixture({ attached: true, desktop: 'view' });
        await f.root.activate();
        const native = f.root.client.request.bind(f.root.client);
        let occupied = true;
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'thread/resume' && occupied) throw new Error('thread already has an active writer');
            if (method === 'turn/interrupt') return {};
            return native(method, params);
        });
        const abort = f.rpc.get(RPC_METHODS.Abort)!;
        await expect(abort({})).rejects.toMatchObject({ code: 'desktop_control_unavailable' });
        expect(f.root.desktopMode).toBe('queue');
        expect(request.mock.calls.some(([method]) => method === 'turn/interrupt')).toBe(false);

        occupied = false;
        f.native.thread.turns = [{ id: 'active-turn', status: 'inProgress', items: [] }];
        await expect(abort({})).resolves.toEqual({ ok: true });
        expect(f.root.desktopMode).toBe('background');
        expect(request.mock.calls.filter(([method]) => method === 'turn/interrupt')).toEqual([
            ['turn/interrupt', { threadId: 'thread', turnId: 'active-turn' }]
        ]);
    });

    it('keeps the original target when the next turn starts during control recovery', async () => {
        const f = await fixture({ attached: true, desktop: 'view' });
        await f.root.activate();
        const native = f.root.client.request.bind(f.root.client);
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'thread/resume') {
                f.native.thread.turns = [{ id: 'next-turn', status: 'inProgress', items: [] }];
            }
            return native(method, params);
        });
        const abort = f.rpc.get(RPC_METHODS.Abort)!;
        await expect(abort({ expectedTurnId: 'old-turn' })).rejects.toMatchObject({ code: 'turn_not_active' });
        expect(f.state().codexActiveTurnId).toBe('next-turn');
        expect(request.mock.calls.some(([method]) => method === 'turn/interrupt')).toBe(false);
    });

    it('reports an unloaded thread without claiming that Mac controls it', async () => {
        const f = await fixture({ attached: true, desktop: 'view' });
        await f.root.activate();
        const native = f.root.client.request.bind(f.root.client);
        const request = vi.spyOn(f.root.client, 'request').mockImplementation(async (method, params) => {
            if (method === 'thread/resume') throw new Error('thread not found: thread');
            return native(method, params);
        });
        await expect(f.rpc.get(RPC_METHODS.Abort)!({})).rejects.toMatchObject({ code: 'operation_unconfirmed' });
        expect(f.root.desktopMode).toBe('view');
        expect(request.mock.calls.some(([method]) => method === 'turn/interrupt')).toBe(false);
    });
});

describe('batch history fork boundaries', () => {
    it.each([1, 2])('forks at the first original member of a %i-member accepted batch', async count => {
        const create = vi.fn().mockResolvedValue({
            threadId: 'child-thread', session: { sessionId: 'child-session' }, initialSettings: vi.fn()
        });
        const f = await fixture({ create });
        await f.root.activate();
        f.submit('A', 'original-A');
        await vi.waitFor(() => expect(f.native.queue).toHaveLength(1));
        if (count === 2) {
            vi.spyOn(f.root.client, 'request').mockImplementation(async (method, raw) => {
                const params = raw as Record<string, unknown>;
                if (method === 'thread/queue/list') return { data: f.native.queue } as never;
                if (method === 'thread/queue/update') {
                    f.native.queue[0].input = params.input;
                    return { queuedSubmission: f.native.queue[0] } as never;
                }
                if (method === 'thread/read') return { thread: structuredClone(f.native.thread) } as never;
                throw new Error(`Unexpected ${method}`);
            });
            f.submit('B', 'original-B');
            await vi.waitFor(() => expect(f.native.queue[0].input).toEqual([{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }]));
        }
        const item = { id: 'user-batch', type: 'userMessage',
            clientId: f.native.queue[0].clientUserMessageId, content: f.native.queue[0].input };
        f.native.thread.turns.push({ id: 'batch-turn', status: 'completed', items: [item] });
        f.native.notify('item/completed', { threadId: 'thread', turnId: 'batch-turn', item });
        await vi.waitFor(() => expect(f.metadata().conversationHistoryPoints?.['original-A']).toBe(true));
        const fork = f.rpc.get(RPC_METHODS.ForkConversation)!;
        expect(await fork({ messageLocalId: 'original-A' })).toEqual({ nativeSessionId: 'child-thread', sessionId: 'child-session' });
        expect(create).toHaveBeenCalledWith('thread/fork', expect.objectContaining({ threadId: 'thread', beforeTurnId: 'batch-turn' }), f.root);
        if (count === 2) {
            await expect(fork({ messageLocalId: 'original-B' })).rejects.toThrow('Cannot cut inside');
        }
        item.content = [{ type: 'text', text: 'unmatched native content' }];
        await expect(fork({ messageLocalId: 'original-A' })).rejects.toThrow('Cannot cut inside');
    });
});

describe('latest completed list fork', () => {
    it('uses an inclusive fixed cutoff while later source turns advance', async () => {
        const initialSettings = vi.fn(async () => {});
        const create = vi.fn<RootHost['create']>(async (_method, params) => {
            expect(params).toMatchObject({ threadId: 'thread', lastTurnId: 'two' });
            expect(params).not.toHaveProperty('beforeTurnId');
            f.native.thread.turns.push({ id: 'later', status: 'inProgress', items: [] });
            return { threadId: 'child', session: { sessionId: 'child-session' }, initialSettings,
                readThread: async () => ({ turns: f.native.thread.turns.slice(0, 2) }) } as unknown as SharedCodexRoot;
        });
        const f = await fixture({ create });
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] },
            { id: 'three', status: 'inProgress', items: [{ id: 'u3', type: 'userMessage', clientId: 'running', content: [{ type: 'text', text: 'running prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        expect(f.metadata().capabilities?.conversationHistory?.forkLatestCompleted).toBe(true);
        const request = vi.spyOn(f.root.client, 'request');
        await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ latestCompleted: true })).resolves.toEqual({
            nativeSessionId: 'child', sessionId: 'child-session', completedTurnId: 'two'
        });
        expect(create).toHaveBeenCalledTimes(1);
        expect(f.state().steeringActive).toBe(true);
        expect(request.mock.calls.some(([method]) => method === 'turn/interrupt')).toBe(false);
    });
    it('refuses empty, unknown and mixed boundary requests before mutation', async () => {
        const create = vi.fn<RootHost['create']>();
        const f = await fixture({ create }); await f.root.activate();
        const fork = f.rpc.get(RPC_METHODS.ForkConversation)!;
        await expect(fork({ latestCompleted: true })).rejects.toThrow('No completed');
        f.native.thread.turns = [{ id: 'bad', status: 'unknown', items: [] }];
        await expect(fork({ latestCompleted: true })).rejects.toThrow('prefix');
        await expect(fork({ latestCompleted: true, messageLocalId: 'first' })).rejects.toThrow();
        expect(create).not.toHaveBeenCalled();
    });
});

describe('fork preview boundary answers', () => {
    const preview = async (f: Awaited<ReturnType<typeof fixture>>, raw: unknown) =>
        f.rpc.get(RPC_METHODS.PreviewForkBoundary)!(raw);

    it('publishes the forkPreview capability for the shared runtime', async () => {
        const f = await fixture();
        await f.root.refresh(); await f.root.activate();
        expect(f.metadata().capabilities?.conversationHistory?.forkPreview).toBe(true);
    });

    it('answers the latestCompleted preview with the completed cutoff and the excluded user row', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] },
            { id: 'three', status: 'inProgress', items: [{ id: 'u3', type: 'userMessage', clientId: 'running', content: [{ type: 'text', text: 'running prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'latestCompleted' })).resolves.toEqual({
            nativeTurnId: 'two', cutBeforeLocalId: 'running'
        });
    });

    it('excludes a failed trailing turn from the running-source preview', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'failed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] },
            { id: 'three', status: 'inProgress', items: [] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'latestCompleted' })).resolves.toEqual({
            nativeTurnId: 'one', cutBeforeLocalId: 'second'
        });
    });

    it('answers an idle current preview with the last turn and no cut', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'current' })).resolves.toEqual({ nativeTurnId: 'two' });
        await expect(preview(f, { mode: 'current' })).resolves.not.toHaveProperty('cutBeforeLocalId');
    });

    it('omits the idle-current pin when the pinned prefix is not terminal', async () => {
        const f = await fixture();
        // A turn left 'unknown' in the rollout (e.g. a crashed write) is not
        // adopted as the running turn, so the idle branch pins the last turn.
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'unknown', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        // Confirm verifies the pinned turn's prefix and would reject this
        // fork; the preview must not answer a pin the confirm refuses. An
        // unpinned answer keeps preview and confirm on the same whole-history
        // cut.
        await expect(preview(f, { mode: 'current' })).resolves.toEqual({});
    });

    it('omits the idle-current pin when a middle turn is unfinished', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'unknown', items: [] },
            { id: 'three', status: 'completed', items: [{ id: 'u3', type: 'userMessage', clientId: 'third', content: [{ type: 'text', text: 'third prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'current' })).resolves.toEqual({});
    });

    it('reads the native thread once for a message preview', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        const read = vi.spyOn(f.root, 'readThread');
        await preview(f, { mode: 'message', messageLocalId: 'second' });
        expect(read).toHaveBeenCalledTimes(1);
    });

    it('answers an empty thread current preview without a pin', async () => {
        const f = await fixture();
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'current' })).resolves.toEqual({});
    });

    it('answers a current preview with the completed cut once a turn starts running', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] },
            { id: 'three', status: 'inProgress', items: [{ id: 'u3', type: 'userMessage', clientId: 'running', content: [{ type: 'text', text: 'running prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'current' })).resolves.toEqual({
            nativeTurnId: 'two', cutBeforeLocalId: 'running'
        });
    });

    it('answers a message preview with the pinned predecessor turn and the excluded row', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'message', messageLocalId: 'second' })).resolves.toEqual({
            nativeTurnId: 'one', cutBeforeLocalId: 'second'
        });
    });

    it('answers a first-turn message preview without a pin', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'message', messageLocalId: 'first' })).resolves.toEqual({
            cutBeforeLocalId: 'first'
        });
    });

    it('refuses a message preview inside a steered turn or without native history', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [
                { id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] },
                { id: 'u2', type: 'userMessage', clientId: 'steer' }
            ] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(preview(f, { mode: 'message', messageLocalId: 'steer' })).rejects.toThrow('first message');
        await expect(preview(f, { mode: 'message', messageLocalId: 'unknown' })).rejects.toThrow('native history point');
    });

    it('refuses a message preview whose completed-turn prefix contains a running turn', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'inProgress', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        // ForkConversation refuses this boundary after the confirm; the
        // preview must refuse it with the same rule before the user commits.
        await expect(preview(f, { mode: 'message', messageLocalId: 'second' }))
            .rejects.toThrow('Historical fork requires a completed turn and history prefix');
    });

    it('skips an empty-text userMessage when naming the excluded boundary row', async () => {
        const f = await fixture();
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] },
            { id: 'three', status: 'inProgress', items: [{ id: 'u3', type: 'userMessage', clientId: 'running', content: [] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        // An empty-text user message never reaches the hub transcript, so
        // naming it as the cut would make the hub preview throw
        // 'Fork boundary message not found'.
        await expect(preview(f, { mode: 'latestCompleted' })).resolves.toEqual({ nativeTurnId: 'two' });
    });

    it('names the original member id when the first excluded turn was queued as a batch', async () => {
        const create = vi.fn().mockResolvedValue({
            threadId: 'child-thread', session: { sessionId: 'child-session' }, initialSettings: vi.fn()
        });
        const f = await fixture({ create });
        await f.root.activate();
        f.submit('A', 'original-A');
        await vi.waitFor(() => expect(f.native.queue).toHaveLength(1));
        vi.spyOn(f.root.client, 'request').mockImplementation(async (method, raw) => {
            const params = raw as Record<string, unknown>;
            if (method === 'thread/queue/list') return { data: f.native.queue } as never;
            if (method === 'thread/queue/update') {
                f.native.queue[0].input = params.input;
                return { queuedSubmission: f.native.queue[0] } as never;
            }
            if (method === 'thread/read') return { thread: structuredClone(f.native.thread) } as never;
            throw new Error(`Unexpected ${method}`);
        });
        f.submit('B', 'original-B');
        await vi.waitFor(() => expect(f.native.queue[0].input).toEqual([{ type: 'text', text: 'A' }, { type: 'text', text: 'B' }]));
        const batchItem = { id: 'user-batch', type: 'userMessage',
            clientUserMessageId: f.native.queue[0].clientUserMessageId, content: f.native.queue[0].input };
        // The native client id of a queued batch is synthetic; the hub rows are
        // keyed by the original member ids.
        expect(f.native.queue[0].clientUserMessageId).toMatch(/^hapi-batch-/);
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'inProgress', items: [batchItem] }
        ];
        f.native.notify('item/completed', { threadId: 'thread', turnId: 'two', item: batchItem });
        await vi.waitFor(() => expect(f.metadata().conversationHistoryPoints?.['original-A']).toBe(true));
        await expect(preview(f, { mode: 'latestCompleted' })).resolves.toEqual({
            nativeTurnId: 'one', cutBeforeLocalId: 'original-A'
        });
        // The confirm must accept the same hub row once the batch turn completes.
        f.native.thread.turns[1].status = 'completed';
        const fork = f.rpc.get(RPC_METHODS.ForkConversation)!;
        await expect(fork({ messageLocalId: 'original-A' })).resolves.toEqual({
            nativeSessionId: 'child-thread', sessionId: 'child-session'
        });
        expect(create).toHaveBeenCalledWith('thread/fork', expect.objectContaining({ threadId: 'thread', beforeTurnId: 'two' }), f.root);
    });
});

describe('pinned fork confirm', () => {
    it('forks through the previewed turn while the source advances past it', async () => {
        const initialSettings = vi.fn(async () => {});
        const create = vi.fn<RootHost['create']>(async (_method, params) => {
            expect(params).toMatchObject({ threadId: 'thread', lastTurnId: 'two' });
            return { threadId: 'child', session: { sessionId: 'child-session' }, initialSettings,
                readThread: async () => ({ turns: [{ id: 'one' }, { id: 'two' }] }) } as unknown as SharedCodexRoot;
        });
        const f = await fixture({ create });
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] },
            { id: 'two', status: 'completed', items: [{ id: 'u2', type: 'userMessage', clientId: 'second', content: [{ type: 'text', text: 'second prompt' }] }] },
            { id: 'three', status: 'inProgress', items: [] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ lastTurnId: 'two' })).resolves.toEqual({
            nativeSessionId: 'child', sessionId: 'child-session', completedTurnId: 'two'
        });
        expect(create).toHaveBeenCalledTimes(1);
    });

    it('rejects the confirm when the pinned turn left the native history', async () => {
        const create = vi.fn<RootHost['create']>();
        const f = await fixture({ create });
        f.native.thread.turns = [
            { id: 'one', status: 'completed', items: [{ id: 'u1', type: 'userMessage', clientId: 'first', content: [{ type: 'text', text: 'first prompt' }] }] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ lastTurnId: 'gone' }))
            .rejects.toThrow('no longer part of the native history');
        expect(create).not.toHaveBeenCalled();
    });

    it('rejects the confirm when the pinned prefix is no longer complete', async () => {
        const create = vi.fn<RootHost['create']>();
        const f = await fixture({ create });
        f.native.thread.turns = [
            { id: 'one', status: 'unknown', items: [] },
            { id: 'two', status: 'completed', items: [] }
        ];
        await f.root.refresh(); await f.root.activate();
        await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ lastTurnId: 'two' }))
            .rejects.toThrow('no longer has a completed native history prefix');
        expect(create).not.toHaveBeenCalled();
    });

    it('keeps latestCompleted rejections when the pin is absent', async () => {
        const create = vi.fn<RootHost['create']>();
        const f = await fixture({ create }); await f.root.activate();
        await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ latestCompleted: true })).rejects.toThrow('No completed');
        expect(create).not.toHaveBeenCalled();
    });
});

describe('completed native prefix validation', () => {
    it('rejects duplicate or unknown native turn identities and states', () => {
        expect(() => latestCompletedForkCutoff([{ id: 'one', status: 'completed' }, { id: 'one', status: 'inProgress' }])).toThrow('ambiguous');
        expect(() => latestCompletedForkCutoff([{ id: 'one', status: 'unknown' }, { id: 'two', status: 'completed' }])).toThrow('prefix');
        expect(() => latestCompletedForkCutoff([{ status: 'completed' }])).toThrow('ambiguous');
    });
    it('uses the last completed turn and excludes a failed trailing turn', () => {
        expect(latestCompletedForkCutoff([{ id: 'one', status: 'completed' }, { id: 'two', status: 'failed' }, { id: 'three', status: 'inProgress' }])).toBe('one');
        expect(latestCompletedForkCutoff([{ id: 'one', status: 'completed' }, { id: 'two', status: 'completed' }])).toBe('two');
    });
});

it('closes a native child whose inherited prefix does not match the requested cutoff', async () => {
    const child = { threadId: 'wrong-child', session: { sessionId: 'wrong-session' },
        readThread: async () => ({ turns: [{ id: 'one' }, { id: 'running' }] }) } as unknown as SharedCodexRoot;
    const end = vi.fn(async () => {});
    const create = vi.fn<RootHost['create']>(async () => child);
    const f = await fixture({ create, end });
    f.native.thread.turns = [{ id: 'one', status: 'completed', items: [] }, { id: 'running', status: 'inProgress', items: [] }];
    await f.root.refresh(); await f.root.activate();
    await expect(f.rpc.get(RPC_METHODS.ForkConversation)!({ latestCompleted: true })).rejects.toThrow('does not match');
    expect(end).toHaveBeenCalledWith(child);
    expect(f.state().steeringActive).toBe(true);
});

describe('completed fork capability snapshot races', () => {
    it('ignores an in-progress snapshot returned after completion and the next turn start', async () => {
        const f = await fixture();
        f.native.thread.turns = [{ id: 'one', status: 'inProgress', items: [] }];
        await f.root.refresh();
        const snapshot = structuredClone(f.native.thread);
        let release!: () => void;
        const read = vi.spyOn(f.root, 'readThread').mockImplementationOnce(async () => {
            await new Promise<void>(resolve => { release = resolve; });
            return snapshot;
        });
        const refresh = f.root.refresh();
        await vi.waitFor(() => expect(release).toBeDefined());
        f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'one', status: 'completed' } });
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'two', status: 'inProgress' } });
        await f.drain();
        expect(f.metadata().capabilities?.conversationHistory?.forkLatestCompleted).toBe(true);
        release(); await refresh; read.mockRestore();
        expect(f.metadata().capabilities?.conversationHistory?.forkLatestCompleted).toBe(true);
        expect(f.state().steeringActive).toBe(true);
    });
    it('rechecks the revision when a queued snapshot metadata updater executes', async () => {
        const f = await fixture();
        f.native.thread.turns = [{ id: 'one', status: 'completed', items: [] }];
        await f.root.refresh();
        f.native.thread.turns = [{ id: 'two', status: 'inProgress', items: [] }];
        const original = f.session.updateMetadata.bind(f.session);
        let delayed: Parameters<ApiSessionClient['updateMetadata']>[0] | undefined;
        const update = vi.spyOn(f.session, 'updateMetadata').mockImplementation(fn => {
            if (!delayed) { delayed = fn; return; }
            return original(fn);
        });
        await f.root.refresh();
        expect(delayed).toBeDefined();
        update.mockRestore();
        f.native.notify('turn/completed', { threadId: 'thread', turn: { id: 'two', status: 'completed' } });
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'three', status: 'inProgress' } });
        await f.drain();
        original(delayed!);
        expect(f.metadata().capabilities?.conversationHistory?.forkLatestCompleted).toBe(true);
    });
});

for (const queued of [false, true]) {
    it(`retains completed-history discovery when only turn/start intervenes (${queued ? 'queued updater' : 'delayed read'})`, async () => {
        const f = await fixture();
        expect(f.metadata().capabilities?.conversationHistory?.forkLatestCompleted).toBe(false);
        f.native.thread.turns = [{ id: 'historical', status: 'completed', items: [] }];
        const original = f.session.updateMetadata.bind(f.session);
        let delayed: Parameters<ApiSessionClient['updateMetadata']>[0] | undefined;
        let release!: () => void;
        const spy = queued ? vi.spyOn(f.session, 'updateMetadata').mockImplementation(fn => {
            if (!delayed) { delayed = fn; return; }
            return original(fn);
        }) : vi.spyOn(f.root, 'readThread').mockImplementationOnce(async () => {
            await new Promise<void>(resolve => { release = resolve; });
            return { turns: [{ id: 'historical', status: 'completed', items: [] }] };
        });
        const refresh = f.root.refresh();
        if (queued) await refresh;
        else await vi.waitFor(() => expect(release).toBeDefined());
        spy.mockRestore();
        f.native.notify('turn/started', { threadId: 'thread', turn: { id: 'next', status: 'inProgress' } });
        await f.drain();
        if (queued) original(delayed!);
        else { release(); await refresh; }
        expect(f.metadata().capabilities?.conversationHistory?.forkLatestCompleted).toBe(true);
        expect(f.state().steeringActive).toBe(true);
    });
}

it('splits queued user messages across a settings-changing slash command', async () => {
    const f = await fixture();
    await f.root.activate();
    // All three callbacks fire before the serial work queue reaches them: the
    // batch key for 'done' must be computed when it enqueues (after /plan
    // updated the settings), not when its callback arrived.
    f.submit('hello', 'm1');
    f.submit('/plan', 'cmd');
    f.submit('done', 'm2');
    await vi.waitFor(() => expect(f.native.queue.length).toBe(2));
    const texts = f.native.queue.map(entry => {
        const input = entry.input as Array<{ text?: string }> | { content?: Array<{ text?: string }> } | string;
        const text = Array.isArray(input)
            ? input.map(part => part.text ?? '').join('')
            : typeof input === 'string' ? input : input.content?.map(part => part.text ?? '').join('') ?? '';
        return text;
    });
    // 'done' must NOT merge into 'hello' across the collaboration-mode change.
    expect(texts[0]).not.toContain('done');
    expect(texts[0]).toContain('hello');
    expect(texts[1]).toContain('done');
});

describe('verified root context usage', () => {
    const line = (entry: unknown) => JSON.stringify(entry) + '\n';
    const meta = line({ type: 'session_meta', payload: { id: 'thread' } });
    const tokenCount = (count: number, timestamp = '2025-02-04T00:00:00Z') => line({
        type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
            model_context_window: 258_400, total_token_usage: { total_tokens: 12_345_678 },
            last_token_usage: { input_tokens: count - 100, output_tokens: 100, cached_input_tokens: 5000, total_tokens: count }
        } }
    });

    it('restores and refreshes the newest complete native count without projecting any billing messages', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-root-usage-'));
        const path = join(directory, 'rollout.jsonl');
        await writeFile(path, meta + line({ type: 'turn_context', payload: { model: 'gpt-test' } }) + tokenCount(85_000)
            + line({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 123456789 } } } })
            + line({ type: 'event_msg', payload: { type: 'token_count', thread_id: 'child', info: { context_tokens: 7 } } }));
        const validateHistory = vi.fn(async (_id: string, thread: unknown) => { Object.assign(thread as object, { path }); });
        const f = await fixture({ directory, attached: true, desktop: 'view', validateHistory });
        expect(validateHistory).toHaveBeenCalled();
        expect(f.state().codexContextUsage).toEqual({ contextSize: 85_000, contextWindow: 258_400, cacheRead: 5000,
            updatedAt: Date.parse('2025-02-04T00:00:00Z'), model: 'gpt-test', source: 'rollout' });
        const updates = f.updateState.mock.calls.length;
        await appendFile(path, tokenCount(92_000, '2025-02-04T00:01:00Z').trimEnd());
        await f.root.refresh();
        expect(f.state().codexContextUsage?.contextSize).toBe(85_000);
        expect(f.updateState.mock.calls.length).toBe(updates);
        await appendFile(path, '\n');
        await f.root.refresh();
        expect(f.state().codexContextUsage?.contextSize).toBe(92_000);
        expect(f.send).not.toHaveBeenCalled();

        f.native.notify('thread/tokenUsage/updated', { threadId: 'thread', tokenUsage: {
            last: { inputTokens: 99_000, outputTokens: 1000, cachedInputTokens: 83_000 }, modelContextWindow: 250_000
        } });
        await f.drain();
        await f.root.refresh();
        expect(f.state().codexContextUsage).toMatchObject({ contextSize: 100_000, contextWindow: 250_000, cacheRead: 83_000, source: 'live' });
        expect(f.send.mock.calls.filter(([body]) => body.type === 'token_count')).toHaveLength(1);
    });

    it('rejects unscoped, child, contradictory, total-only and invalid updates and respects explicit zero', async () => {
        const f = await fixture();
        f.native.notify('thread/started', { thread: { id: 'child', parentThreadId: 'thread' } });
        for (const params of [
            { tokenUsage: { contextTokens: 2 } },
            { threadId: 'child', tokenUsage: { last: { totalTokens: 1 } } },
            { threadId: 'thread', tokenUsage: { scope: { role: 'child' }, contextTokens: 1 } },
            { threadId: 'thread', tokenUsage: { threadId: 'other', contextTokens: 1 } },
            { threadId: 'thread', tokenUsage: { total: { inputTokens: 9000, outputTokens: 50 } } },
            { threadId: 'thread', tokenUsage: { last: { inputTokens: -1 } } }
        ]) f.native.notify('thread/tokenUsage/updated', params);
        await f.drain();
        expect(f.state().codexContextUsage).toBeNull();
        f.native.notify('thread/tokenUsage/updated', { threadId: 'thread', tokenUsage: {
            contextTokens: 0, modelContextWindow: 0, last: { totalTokens: 55 }, model: '/private/path' } });
        await f.drain();
        expect(f.state().codexContextUsage).toEqual({ contextSize: 0, source: 'live', updatedAt: expect.any(Number) });
    });

    it('preserves the last verified report while reopening the same thread, never across a fork', async () => {
        const previous = { contextSize: 1024, updatedAt: 123, source: 'live' as const };
        const initialState = { codexContextUsage: previous };
        const same = await fixture({ initialState, metadata: { codexSessionId: 'thread' } });
        expect(same.state().codexContextUsage).toEqual(previous);
        const different = await fixture({ initialState, metadata: { codexSessionId: 'old' } });
        expect(different.state().codexContextUsage).toBeNull();
    });

    it('discards a pre-compaction count, then reports the native retained estimate including after re-entry', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'hapi-compact-usage-'));
        const path = join(directory, 'rollout.jsonl');
        await writeFile(path, meta + tokenCount(204_000));
        const f = await fixture({ directory, resumeSettings: { thread: { id: 'thread', path, turns: [] } } });
        Object.assign(f.native.thread, { path });
        expect(f.state().codexContextUsage?.contextSize).toBe(204_000);
        await appendFile(path, line({ type: 'compacted', payload: {} }));
        await f.root.refresh();
        expect(f.state().codexContextUsage).toBeNull();
        await appendFile(path, line({ type: 'event_msg', payload: { type: 'token_count', info: {
            model_context_window: 258400, last_usage_includes_reasoning: true,
            last_token_usage: { input_tokens: 0, output_tokens: 0, total_tokens: 13021 }
        } } }));
        f.native.notify('thread/compacted', { threadId: 'thread', turnId: 'turn' });
        await f.drain();
        const expected = { contextSize: 13021, contextWindow: 258400, source: 'compaction' };
        expect(f.state().codexContextUsage).toMatchObject(expected);
        const reopened = await fixture({ attached: true, desktop: 'view',
            validateHistory: async (_id, thread) => { Object.assign(thread as object, { path }); } });
        expect(reopened.state().codexContextUsage).toMatchObject(expected);
        expect(reopened.send).not.toHaveBeenCalled();
    });
});
