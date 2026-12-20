import type { OwnerAnswer, OwnerResult } from './windowsAnswerOwner';
import { createHash } from 'node:crypto';
import { codexQuestionRequestId, isDesktopQuestionAnswer } from '@hapi/protocol';
import { SessionControlError } from '@hapi/protocol/rpcMethods';
import { DesktopAnswerRequestSchema, type DesktopAnswerResult } from '@hapi/protocol/schemas';
import { isIndeterminateError, type CodexAppServerClient } from '../codexAppServerClient';
import { asyncQuestionReplies, questionEvent, questionAnswerText, type SharedCodexAsyncQuestions } from './asyncQuestions';
import { record } from './gateway';
import { latestQuestionTurn } from './questionTurns';
import { SubmissionSchema, type AnswerLedger, type SharedCodexQueue } from './queue';

export type DesktopWake = { check(): Promise<boolean>; wake(): Promise<void> };
type Status = DesktopAnswerResult['status'];
// A confirmed withdrawal is neither a native receipt nor uncertain delivery.
type Reconciliation = Status | 'withdrawn';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const inactive = () => new SessionControlError('permission_request_inactive', 'The question is no longer pending.');
const unavailable = () => new SessionControlError('desktop_control_unavailable', 'Could not verify the desktop conversation.');
function members(clientId: string, entry: AnswerLedger[string]): string[] {
    return entry.requestIds ?? [clientId.slice(0, -':answer'.length)];
}
const wakeDelays = [2_000, 5_000, 8_000];

type Options = {
    queue: SharedCodexQueue;
    client: Pick<CodexAppServerClient, 'request'>;
    questions: SharedCodexAsyncQuestions;
    // Read and validate the exact native root while holding the queue lock.
    // Do not call refresh() here: it also waits on that lock.
    read(): Promise<Record<string, unknown>>;
    ownsThread(): boolean;
    assertActive(): void;
    direct(text: string, clientId: string): Promise<void>;
    wake?: DesktopWake;
    windowsWriter?: {
        check(): Promise<boolean>;
        acquire(): Promise<'busy' | 'acquired'>;
        received(): void;
        dispatch?(input: OwnerAnswer): Promise<OwnerResult>;
    };
};

/** Mobile answers are user inputs for the original question, never approvals. */
export class DesktopAnswers {
    constructor(private readonly options: Options) {}

    private pending() {
        return this.options.questions.desktopQuestions(this.options.queue.threadId);
    }

    isReady(id: string): boolean {
        return this.pending().some(p => p.question.id === id && p.desktopAnswer === 'ready' && !p.submitted);
    }

    private async available(): Promise<boolean> {
        return this.options.ownsThread() || !!await (this.options.windowsWriter ?? this.options.wake)?.check();
    }

    async submit(raw: unknown): Promise<DesktopAnswerResult> {
        const { id, answers, turnId } = DesktopAnswerRequestSchema.parse(raw);
        const { queue, questions, read, direct, client, assertActive, ownsThread } = this.options;
        const threadId = queue.threadId;
        const itemIds = Object.keys(answers);
        const ids = itemIds.map(itemId => codexQuestionRequestId(threadId, itemId));
        const invalid = () => new SessionControlError('operation_rejected', 'Invalid answer for this question.');
        if (id !== ids[0]) throw invalid();
        const resolved = () => ids.every(key => questions.isResolved(key));
        const current = (thread: unknown) => ids.every(key => questions.current(key, thread));
        const clientId = id + ':answer';
        return queue.withAnswers(async (ledger, save) => {
            assertActive();
            const pending = this.pending();
            const group = ids.map(key => {
                const entry = pending.find(p => p.question.id === key);
                if (!entry?.desktopAnswer || (turnId && turnId !== entry.turnId)) throw inactive();
                return entry;
            });
            const replies = group.map(({ question }) => {
                const values = answers[question.questionItemId]?.answers;
                if (!values || !isDesktopQuestionAnswer(values, question.options)) throw invalid();
                return { question, values };
            });
            const text = questionAnswerText(replies);
            // A legacy client may retry one member of a batch. Never admit a
            // second copy through a different first id, even after a restart.
            const existing = Object.entries(ledger).find(([key, entry]) =>
                members(key, entry).some(member => ids.includes(member)));
            if (existing && (existing[1].hash !== digest(text) || existing[0] !== clientId)) {
                if (ids.length > 1) throw inactive();
                return { ok: true, status: 'unconfirmed' };
            }
            const phase = group[0].desktopAnswer!;
            if (group.some(p => p.desktopAnswer !== phase)) throw inactive();
            if (phase !== 'ready') return { ok: true, status: phase };
            if (existing || group.some(p => p.submitted)) return { ok: true, status: 'unconfirmed' };
            if (!await this.available()) {
                questions.setDesktopAnswers(ids, undefined);
                throw unavailable();
            }
            const list = await queue.list();
            const thread = await read();
            if (resolved()) return { ok: true, status: 'resolved' };
            if (!ids.every(key => this.isReady(key)) || !current(thread)) throw inactive();

            const previous = list.some(item => ids.some(key => item.clientUserMessageId === key + ':answer') || item.input.some(part =>
                typeof part.text === 'string' && asyncQuestionReplies(part.text).some(r => itemIds.includes(r.questionItemId))));
            if (previous) {
                questions.setDesktopAnswers(ids, 'unconfirmed');
                return { ok: true, status: 'unconfirmed' };
            }
            const queued = !ownsThread() || list.length !== 0;
            const entry: AnswerLedger[string] = {
                queued, hash: digest(text), started: Date.now(), wakes: 0, nextWake: 0,
                ...(ids.length > 1 ? { requestIds: ids } : {})
            };
            ledger[clientId] = entry;
            questions.setDesktopAnswers(ids, 'sending');
            try {
                await save();
                assertActive();
                // fsync can span a concurrent native turn. Never reuse the earlier admission check.
                const latest = await read();
                if (!current(latest)) {
                    if (!resolved()) throw inactive();
                    delete ledger[clientId]; await save();
                    return { ok: true, status: 'resolved' };
                }
                assertActive();
                // A question can be waiting inside the current turn. A second
                // app-server has only persisted history. Ask the original writer
                // about this exact turn before any durable queue submission.
                const target = group[0].turnId;
                const dispatch = this.options.windowsWriter?.dispatch;
                let fallback = latest;
                if (queued && !list.length && dispatch && target && group.every(p => p.turnId === target)
                    && typeof latest.cwd === 'string') {
                    const result = await dispatch({ threadId, expectedTurnId: target, cwd: latest.cwd,
                        question: { id, answers, ...(turnId ? { turnId } : {}) }, hash: entry.hash }).catch(() => 'unknown' as const);
                    if (result === 'stale') throw unavailable();
                    if (result === 'unknown') {
                        questions.setDesktopAnswers(ids, 'unconfirmed');
                        return { ok: true, status: 'unconfirmed' };
                    }
                    if (typeof result === 'object') {
                        entry.nativeId = result.queuedId;
                        try { await save(); } catch {
                            questions.setDesktopAnswers(ids, 'unconfirmed');
                            return { ok: true, status: 'unconfirmed' };
                        }
                        questionEvent('owner-queue', id);
                        questions.setDesktopAnswers(ids, 'queued');
                        return { ok: true, status: 'queued' };
                    }
                    if (result === 'steered') {
                        // A transport ACK is not a native receipt. The saved
                        // intent also blocks any re-add after a worker restart.
                        entry.queued = false;
                        try { await save(); } catch {
                            questions.setDesktopAnswers(ids, 'unconfirmed');
                            return { ok: true, status: 'unconfirmed' };
                        }
                        questionEvent('owner-steer', id);
                        return { ok: true, status: 'sending' };
                    }
                    const fresh = await read();
                    if (!current(fresh)) {
                        if (!resolved()) throw inactive();
                        delete ledger[clientId]; await save();
                        return { ok: true, status: 'resolved' };
                    }
                    fallback = fresh;
                    if ((await queue.list()).length) throw unavailable();
                    assertActive();
                }
                if (queued && this.options.windowsWriter && !ownsThread()) {
                    // An external reader sees an unfinished desktop turn as
                    // interrupted, without a completion time. Like macOS, allow
                    // a single native submission while the original GUI works.
                    // A stale or uncertain owner dispatch has already returned.
                    const last = Array.isArray(fallback.turns) && latestQuestionTurn(fallback.turns);
                    if (!last) throw inactive();
                    if (last.status !== 'completed') {
                        const live = last.status === 'inProgress' || (last.status === 'interrupted' &&
                            last.completedAt === null && last.durationMs == null);
                        if (!live || !target || last.id !== target || !group.every(p => p.turnId === target) ||
                            !await this.options.wake?.check()) throw unavailable();
                        assertActive();
                    }
                }
                if (!queued) {
                    await direct(text, clientId);
                    questionEvent('sent', id);
                } else {
                    const result = record(await client.request('thread/queue/add', {
                        threadId, input: [{ type: 'text', text }], clientUserMessageId: clientId
                    }));
                    questionEvent('queue-ack', id);
                    const parsed = SubmissionSchema.safeParse(result.queuedSubmission);
                    if (parsed.success && parsed.data.clientUserMessageId === clientId) entry.nativeId = parsed.data.id;
                }
            } catch (error) {
                if (!isIndeterminateError(error)) {
                    delete ledger[clientId]; await save();
                    questions.setDesktopAnswers(ids, 'ready');
                    throw error;
                }
                questions.setDesktopAnswers(ids, 'unconfirmed');
                return { ok: true, status: 'unconfirmed' };
            }
            // Once accepted, failures in observation or wake must never re-enable submission.
            let status: Reconciliation = 'sending';
            if (queued) {
                try {
                    await save();
                    status = await this.reconcile(clientId, entry, ledger, save);
                } catch { status = 'unconfirmed'; }
            }
            if (resolved()) return { ok: true, status: 'resolved' };
            if (status === 'withdrawn') {
                throw new SessionControlError('operation_rejected', 'Another client answered part of this batch. Review the remaining questions.');
            }
            if (status !== 'resolved') questions.setDesktopAnswers(ids, status);
            return { ok: true, status };
        });
    }

    /** Called only after projecting validated native history. */
    async sync(): Promise<void> {
        const { queue, questions } = this.options;
        if (!queue.hasAnswerLedger && !this.pending().length) return;
        await queue.withAnswers(async (ledger, save) => {
            for (const [clientId, entry] of Object.entries(ledger)) {
                const ids = members(clientId, entry);
                const status = await this.reconcile(clientId, entry, ledger, save).catch(() => 'unconfirmed' as const);
                if (status !== 'resolved' && status !== 'withdrawn') questions.setDesktopAnswers(ids, status);
            }
            const pending = this.pending().filter(p => !p.submitted && !p.desktopAnswer);
            if (!pending.length) return;
            const ready = await this.available();
            questions.setDesktopAnswers(pending.map(p => p.question.id), ready ? 'ready' : undefined);
        });
    }

    private async reconcile(clientId: string, entry: AnswerLedger[string], ledger: AnswerLedger, save: () => Promise<void>): Promise<Reconciliation> {
        const { queue, questions, client, ownsThread, wake, windowsWriter, assertActive, read } = this.options;
        const ids = members(clientId, entry);
        const hasReceipt = () => ids.some(id => questions.isResolved(id));
        const allCurrent = () => ids.every(id => questions.current(id));
        // Recheck the binding and the history before late retries, including on
        // restart. A concurrent desktop reply always wins over a queued copy.
        // A different queued message can legitimately open the next turn
        // first. Retire the controls, keep our delivery record until a receipt.
        // A partial reply can itself open the next turn and expire its siblings.
        // In that case the queued copy still conflicts with a real receipt.
        if (!hasReceipt() && ids.some(id => questions.isExpired(id))) {
            if (!entry.retired) { entry.retired = true; await save(); }
            return 'unconfirmed';
        }
        const items = entry.queued ? await queue.list() : [];
        const findCopy = (list: typeof items) => {
            const matches = list.filter(item => item.clientUserMessageId === clientId);
            const item = matches.length === 1 ? matches[0] : undefined;
            if (!item || (entry.nativeId && entry.nativeId !== item.id) || item.input.length !== 1
                || item.input[0].type !== 'text' || typeof item.input[0].text !== 'string'
                || digest(item.input[0].text) !== entry.hash) return;
            return item;
        };
        const item = findCopy(items);
        // Windows checks ownership over stdio. A confirmed busy writer may
        // outlive the short GUI wake schedule. An unknown outcome must not
        // authorize another resume after a disconnect or process restart.
        const canCheckWriter = windowsWriter
            ? !!entry.nativeId && item === items[0] && !ownsThread() && (entry.wakes === 0 || entry.waitingForWindowsWriter)
            : entry.wakes < wakeDelays.length;
        const verified = item && (hasReceipt() || (Date.now() >= entry.nextWake && canCheckWriter))
            ? await read() : undefined;
        if (hasReceipt()) {
            if (verified && item && entry.nativeId === item.id) {
                // Native edits are independent of our lock. Recheck the exact
                // id and bytes after the potentially slow history read.
                if (!findCopy(await queue.list())) return 'unconfirmed';
                assertActive();
                const result = record(await client.request('thread/queue/delete', {
                    threadId: queue.threadId, queuedSubmissionId: item.id
                }));
                if (result.deleted !== true) return 'unconfirmed';
            } else if (!ids.every(id => questions.isResolved(id))) {
                // A missing, changed or unacknowledged copy may still be consumed.
                return 'unconfirmed';
            }
            delete ledger[clientId]; await save();
            if (ids.every(id => questions.isResolved(id))) {
                if (windowsWriter && !ownsThread()) windowsWriter.received();
                return 'resolved';
            }
            // A positive delete ACK releases only still-live siblings. Do not
            // replay them automatically or resurrect questions from past turns.
            const remaining = ids.filter(id => questions.current(id, verified));
            questions.setDesktopAnswers(remaining, 'ready');
            return 'withdrawn';
        }
        const now = Date.now();
        if (!entry.queued) return now - entry.started < 8_000 ? 'sending' : 'unconfirmed';
        if (!item || !allCurrent()) return 'unconfirmed';
        if (windowsWriter) {
            if (!entry.nativeId) return 'unconfirmed';
            // The receipt can arrive late. Keep the same queue entry and
            // writer checks alive, but do not report indefinite progress.
            const waiting = now - entry.started >= 60_000 ? 'unconfirmed' : 'queued';
            if (ownsThread()) return waiting;
            if (entry.wakes && !entry.waitingForWindowsWriter) return 'unconfirmed';
            if (items[0] !== item || now < entry.nextWake || !verified) return waiting;
            entry.nextWake = now + (wakeDelays[entry.wakes] ?? 15_000);
            entry.wakes++;
            delete entry.waitingForWindowsWriter;
            await save();
            const current = await queue.list();
            assertActive();
            if (!allCurrent() || !current.length || findCopy(current) !== current[0]) return 'unconfirmed';
            if (await windowsWriter.acquire() === 'busy') {
                entry.waitingForWindowsWriter = true;
                await save();
                // Same wake budget as macOS. After that only observe the
                // existing entry and handle a later release of the writer.
                if (wake && entry.wakes <= wakeDelays.length && now - entry.started < 60_000) {
                    const pending = await queue.list();
                    if (allCurrent() && pending.length && findCopy(pending) === pending[0]) {
                        assertActive();
                        await wake.wake().catch(() => questionEvent('wake-unavailable', ids[0]));
                    }
                }
            }
            return waiting;
        }
        if (now < entry.nextWake) return 'queued';
        if (entry.wakes >= wakeDelays.length || now - entry.started > 60_000) return items[0] === item ? 'unconfirmed' : 'queued';
        entry.nativeId = item.id;
        entry.nextWake = now + wakeDelays[entry.wakes++];
        await save();
        assertActive();
        if (ids.every(id => questions.isResolved(id))) return 'resolved';
        if (!allCurrent()) return 'unconfirmed';
        // The owner drains the queue in order. Never issue another add or take over the writer.
        if (ownsThread()) await client.request('thread/resume', { threadId: queue.threadId, excludeTurns: true });
        else if (wake) await wake.wake();
        else return 'unconfirmed';
        return 'queued';
    }
}
