import type { ApiSessionClient } from '@/api/apiSession';
import type { AgentState } from '@/api/types';
import { codexQuestionRequestId as requestId } from '@hapi/protocol';
import { SessionControlError } from '@hapi/protocol/rpcMethods';
import { isIndeterminateError } from '../codexAppServerClient';
import type { PermissionReply } from './permissions';
import { record, string } from './gateway';
import { admittedInput, latestQuestionTurn, QuestionTurns, substantive } from './questionTurns';
import { createHash } from 'node:crypto';
import { logger } from '@/ui/logger';

export type AsyncQuestion = {
    id: string;
    threadId: string;
    questionItemId: string;
    title: string;
    options: string[];
    input: {
        isBlocking: false;
        questions: Array<{ id: string; question: string; isOther: true; options: Array<{ label: string; description: string }> }>;
    };
};

export function asyncQuestionReplies(text: string, requireComplete = false): Array<{ questionItemId: string; question?: string; answer: string }> {
    const opening = '<send_user_message_question_reply>';
    const closing = '</send_user_message_question_reply>';
    text = text.trim();
    if (!text.startsWith(opening) || !text.endsWith(closing)) return [];
    let replies: unknown;
    try { replies = JSON.parse(text.slice(opening.length, -closing.length)); } catch { return []; }
    const entries = Array.isArray(replies) ? replies : [replies];
    const results = entries.flatMap(reply => {
        const parsed = record(reply);
        const questionItemId = string(parsed.questionItemId);
        return questionItemId && typeof parsed.answer === 'string'
            ? [{ questionItemId, question: string(parsed.question), answer: parsed.answer }] : [];
    });
    return requireComplete && new Set(results.map(r => r.questionItemId)).size !== entries.length ? [] : results;
}

/** Async questions are agentMessage items, not requestUserInput server requests. */
export function asyncQuestionsForItem(threadId: string, value: unknown): AsyncQuestion[] {
    const item = record(value);
    const itemId = string(item.id);
    if (item.type !== 'agentMessage' || item.delivery !== 'async' || !itemId || !Array.isArray(item.questions)) return [];
    return item.questions.flatMap((value, index) => {
        const question = record(value);
        const title = string(question.title);
        if (!title) return [];
        const options = Array.isArray(question.options) ? question.options.filter((option): option is string => typeof option === 'string') : [];
        // This is the native TUI's identity, including the index within a batch.
        const questionItemId = JSON.stringify(['request_user_input_async', itemId, index]);
        return [{ id: requestId(threadId, questionItemId), threadId, questionItemId, title, options, input: {
            isBlocking: false as const,
            questions: [{ id: questionItemId, question: title, isOther: true as const,
                options: options.map(label => ({ label, description: '' })) }]
        } }];
    });
}

type DesktopAnswer = NonNullable<NonNullable<AgentState['requests']>[string]['desktopAnswer']>;
type Pending = { question: AsyncQuestion; turnId?: string; submitted: boolean; desktopAnswer?: DesktopAnswer };
type Resolution = { status: 'resolved'; answer: string } | { status: 'canceled'; decision?: 'denied'; reason?: 'expired' };

export function questionEvent(event: string, id: string): void {
    logger.debug('[Codex question]', { event, question: createHash('sha256').update(id).digest('hex').slice(0, 12) });
}

function questionReply({ question, values }: { question: AsyncQuestion; values: string[] }) {
    const answer = values.filter(value => value !== 'None of the above' || question.options.includes(value))
        .map(value => !question.options.includes(value) && value.startsWith('user_note: ') ? value.slice('user_note: '.length) : value)
        .join('\n');
    if (!answer.trim()) throw new Error('An answer is required');
    return { answer, question: question.title, questionItemId: question.questionItemId };
}

export function questionAnswerText(replies: { question: AsyncQuestion; values: string[] }[]): string {
    return `<send_user_message_question_reply>\n${JSON.stringify(replies.map(questionReply))}\n</send_user_message_question_reply>`;
}

/** Reuses the existing question UI; replies are native user input, never RPC responses. */
export class SharedCodexAsyncQuestions {
    private readonly pending = new Map<string, Pending>();
    get hasPending(): boolean { return this.pending.size > 0; }
    private readonly questions = new Map<string, AsyncQuestion>();
    private readonly completed = new Map<string, Resolution>();
    private readonly window = new QuestionTurns();
    private readonly settled = new Map<string, Resolution>();
    private readonly lastActivity = new Map<string, string>();
    private closed = false;
    private batch?: Array<(state: AgentState) => AgentState>;

    private update(change: (state: AgentState) => AgentState): void {
        if (this.batch) this.batch.push(change);
        else this.session.updateAgentState(change);
    }

    private transaction(work: () => void): void {
        if (this.batch) return work();
        const batch: Array<(state: AgentState) => AgentState> = [];
        this.batch = batch;
        try { work(); } finally { this.batch = undefined; }
        if (batch.length) this.session.updateAgentState(state => batch.reduce((s, apply) => apply(s), state));
    }


    constructor(private readonly session: ApiSessionClient,
        private readonly submit: (threadId: string, text: string, clientUserMessageId: string) => Promise<void>,
        private readonly completedAtBootstrap: AgentState['completedRequests'],
        private readonly replayIds?: ReadonlySet<string>) {}

    pendingThread(id: string): string | undefined {
        const pending = this.pending.get(id);
        if (pending?.submitted) {
            throw new SessionControlError('operation_unconfirmed', 'Wait for Codex to confirm the previous answer before retrying.');
        }
        return pending?.question.threadId;
    }

    desktopQuestions(threadId: string) {
        return [...this.pending.values()].filter(p => p.question.threadId === threadId);
    }

    isResolved(id: string): boolean { return this.completed.get(id)?.status === 'resolved'; }

    setDesktopAnswers(ids: string[], status: DesktopAnswer | undefined): void {
        if (this.closed) return;
        const updates: { id: string; turnId?: string }[] = [];
        for (const id of ids) {
            const pending = this.pending.get(id);
            if (!pending || pending.desktopAnswer === status) continue;
            pending.desktopAnswer = status;
            pending.submitted = !!status && status !== 'ready';
            updates.push({ id, turnId: status ? pending.turnId : undefined });
        }
        if (!updates.length) return;
        this.update(state => {
            const requests = { ...state.requests };
            for (const { id, turnId } of updates) {
                if (requests[id]) requests[id] = { ...requests[id], desktopAnswer: status, desktopQuestionTurnId: turnId };
            }
            return { ...state, requests };
        });
    }

    isExpired(id: string): boolean {
        const result = this.completed.get(id);
        return result?.status === 'canceled' && result.reason === 'expired';
    }

    /** A matching item anywhere in the transcript is insufficient for a write. */
    current(id: string, thread?: unknown): boolean {
        const pending = this.pending.get(id);
        if (!pending || this.closed) return false;
        const { question, turnId } = pending;
        if (turnId && !this.window.active(question.threadId, turnId)) return false;
        if (thread === undefined) return true;
        const snapshot = record(thread);
        if (!turnId || snapshot.id !== question.threadId || !Array.isArray(snapshot.turns)) return false;
        const last = latestQuestionTurn(snapshot.turns);
        return last?.id === turnId && Array.isArray(last.items) && last.items.some(item =>
            asyncQuestionsForItem(question.threadId, item).some(q => q.id === id && q.title === question.title
                && JSON.stringify(q.options) === JSON.stringify(question.options)));
    }

    private noteTurn(threadId: string, turnId: string): void {
        if (this.lastActivity.get(threadId) !== turnId) {
            this.lastActivity.set(threadId, turnId);
            questionEvent('turn-started', turnId);
        }
    }

    private expirePast(threadId: string): void {
        for (const { question, turnId } of this.desktopQuestions(threadId)) {
            if (turnId && !this.window.active(threadId, turnId)) this.expire(question);
        }
    }

    private expire(question: AsyncQuestion): void {
        const resolution = { status: 'canceled', reason: 'expired' } as const;
        this.completed.set(question.id, resolution);
        questionEvent('expired', question.id);
        this.resolve(question, resolution);
    }

    private receipt(threadId: string, item: Record<string, unknown>): void {
        if (!admittedInput(item)) return;
        const parts = item.content ?? item.input;
        if (!Array.isArray(parts)) return;
        for (const part of parts) {
            if (record(part).type !== 'text') continue;
            for (const reply of asyncQuestionReplies(string(record(part).text) ?? '')) {
                const id = requestId(threadId, reply.questionItemId);
                if (this.completed.get(id)?.status === 'resolved') continue;
                const resolution = { status: 'resolved' as const, answer: reply.answer };
                this.completed.set(id, resolution);
                const question = this.questions.get(id);
                if (question) {
                    questionEvent('native-receipt', id);
                    this.resolve(question, resolution);
                }
            }
        }
    }

    observeTurn(threadId: string, raw: unknown): void {
        if (this.closed) return;
        const turn = record(raw);
        this.transaction(() => {
            if (Array.isArray(turn.items)) for (const item of turn.items) this.receipt(threadId, record(item));
            if (this.window.observe(threadId, turn)) {
                this.noteTurn(threadId, String(turn.id));
                this.expirePast(threadId);
            }
        });
    }

    observeItem(threadId: string, value: unknown, turnId?: string, fromHistory = false): void {
        if (this.closed) return;
        const item = record(value);
        this.receipt(threadId, item);
        if (turnId && !fromHistory && substantive(item) && this.window.advance(threadId, turnId)) {
            this.noteTurn(threadId, turnId);
            this.transaction(() => this.expirePast(threadId));
        }
        for (const question of asyncQuestionsForItem(threadId, item)) {
            this.questions.set(question.id, question);
            const resolution = this.completed.get(question.id);
            if (resolution) {
                if (this.settled.get(question.id) !== resolution) this.resolve(question, resolution);
                continue;
            }
            const prior = this.completedAtBootstrap?.[question.id];
            // Transient withdrawal on shutdown must not be confused with an
            // explicit dismissal, a superseded turn or a confirmed answer.
            if (prior?.decision === 'denied' || prior?.status === 'resolved') continue;
            if (prior?.reason === 'expired' || (turnId && !this.window.active(threadId, turnId))) {
                this.expire(question);
                continue;
            }
            if (this.pending.has(question.id)) continue;
            this.pending.set(question.id, { question, turnId, submitted: false });
            questionEvent('created', question.id);
            this.update(state => {
                const completedRequests = { ...state.completedRequests };
                delete completedRequests[question.id];
                return { ...state, completedRequests, requests: { ...state.requests, [question.id]: {
                    tool: 'request_user_input', toolCallId: question.id, arguments: question.input,
                    createdAt: typeof item.completedAtMs === 'number' ? item.completedAtMs : Date.now()
                } } };
            });
        }
    }

    /** Compute eligibility before projecting even the first historical item.
     * A stale read may supply a genuine receipt but cannot change the current turn. */
    history(threadId: string, thread: unknown, fresh = true): void {
        const turns = record(thread).turns;
        if (this.closed || !Array.isArray(turns)) return;
        this.transaction(() => {
            for (const turn of turns) {
                const items = record(turn).items;
                if (Array.isArray(items)) for (const item of items) this.receipt(threadId, record(item));
            }
            if (fresh && this.window.snapshot(threadId, turns)) {
                const latest = latestQuestionTurn(turns);
                if (latest) this.noteTurn(threadId, String(latest.id));
                this.expirePast(threadId);
            }
        });
    }

    async answer(reply: PermissionReply): Promise<boolean> {
        const pending = this.pending.get(reply.id);
        if (!pending) return false;
        if (!this.current(reply.id)) throw new SessionControlError('permission_request_inactive', 'Question is no longer current.');
        if (this.closed || pending.submitted) throw new Error('Question already submitted or unavailable');
        const question = pending.question;
        if (!reply.approved) {
            // Dismissing an optional follow-up must not interrupt the running turn.
            const resolution = { status: 'canceled', decision: 'denied' } as const;
            this.completed.set(question.id, resolution);
            this.resolve(question, resolution);
            return true;
        }
        const raw = reply.answers?.[question.questionItemId];
        const values = Array.isArray(raw) ? raw : raw?.answers;
        if (!values?.length) throw new Error('An answer is required');
        const text = questionAnswerText([{ question, values }]);
        pending.submitted = true;
        try {
            await this.submit(question.threadId, text, `${question.id}:answer`);
        } catch (error) {
            // A lost acknowledgement cannot authorize another copy of the answer.
            if (!isIndeterminateError(error)) pending.submitted = false;
            throw error;
        }
        // Native input/history, including an answer from another surface, settles
        // the card. Acceptance alone does not prove the answer was consumed.
        return true;
    }

    private resolve(question: AsyncQuestion, resolution: Resolution, emitResult = true): void {
        this.pending.delete(question.id);
        this.settled.set(question.id, resolution);
        const reason = resolution.status === 'canceled' ? resolution.reason : undefined;
        const answers = resolution.status === 'resolved' ? {
            [question.questionItemId]: { answers: [question.options.includes(resolution.answer) ? resolution.answer : `user_note: ${resolution.answer}`] }
        } : undefined;
        const id = `codex:${question.threadId}:${question.id}:${reason ?? resolution.status}`;
        const message = { type: 'tool-call-result', callId: question.id, output: { status: resolution.status, ...(reason ? { reason } : {}), ...(answers ? { answers } : {}) }, id };
        const rootThreadId = this.session.getMetadata()?.codexSessionId;
        if (emitResult && !this.replayIds?.has(id)) this.session.sendAgentMessage(rootThreadId && rootThreadId !== question.threadId ? {
            type: 'agent-run-trace', agentId: question.threadId, cardId: `codex-agent:${question.threadId}`, message, id,
            scope: { role: 'child', threadId: question.threadId, parentThreadId: rootThreadId }, scope_role: 'child'
        } : message, id);
        this.update(state => {
            const requests = { ...state.requests };
            const prior = requests[question.id] ?? state.completedRequests?.[question.id];
            delete requests[question.id];
            return { ...state, requests, completedRequests: { ...state.completedRequests, [question.id]: {
                tool: 'request_user_input', toolCallId: question.id, arguments: question.input,
                createdAt: prior?.createdAt, completedAt: state.completedRequests?.[question.id]?.completedAt ?? Date.now(),
                status: resolution.status, ...(reason ? { reason } : {}), ...(answers ? { answers } : {}), decision: resolution.status === 'canceled' ? resolution.decision : undefined
            } } };
        });
    }

    close(): void {
        this.closed = true;
        // These questions still exist natively and can be restored on resume.
        // Withdraw controls without persisting a false native completion.
        this.transaction(() => {
            for (const { question } of this.pending.values()) this.resolve(question, { status: 'canceled' }, false);
        });
    }
}
