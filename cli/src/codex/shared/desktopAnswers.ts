import { createHash } from 'node:crypto';
import { SessionControlError } from '@hapi/protocol/rpcMethods';
import { DesktopAnswerRequestSchema, type DesktopAnswerResult } from '@hapi/protocol/schemas';
import { isIndeterminateError, type CodexAppServerClient } from '../codexAppServerClient';
import { asyncQuestionReplies, questionEvent, questionAnswerText, type SharedCodexAsyncQuestions } from './asyncQuestions';
import { record } from './gateway';
import { SubmissionSchema, type AnswerLedger, type SharedCodexQueue } from './queue';

export type DesktopWake = { check(): Promise<boolean>; wake(): Promise<void> };
type Status = DesktopAnswerResult['status'];
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const inactive = () => new SessionControlError('permission_request_inactive', 'The question is no longer pending.');
const unavailable = () => new SessionControlError('desktop_control_unavailable', 'Could not verify the desktop conversation.');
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
        return this.options.ownsThread() || !!await this.options.wake?.check();
    }

    async submit(raw: unknown): Promise<DesktopAnswerResult> {
        const { id, answers } = DesktopAnswerRequestSchema.parse(raw);
        const { queue, questions, read, direct, client, assertActive, ownsThread } = this.options;
        return queue.withAnswers(async (ledger, save) => {
            assertActive();
            const pending = this.pending().find(p => p.question.id === id);
            if (!pending?.desktopAnswer) throw inactive();
            const { question } = pending;
            const values = answers[question.questionItemId]?.answers;
            if (!values?.length || values.some(v => !question.options.includes(v)
                && v !== 'None of the above' && !v.startsWith('user_note: '))) {
                throw new SessionControlError('operation_rejected', 'Invalid answer for this question.');
            }
            if (pending.desktopAnswer !== 'ready') return { ok: true, status: pending.desktopAnswer };
            if (pending.submitted || ledger[id + ':answer']) return { ok: true, status: 'unconfirmed' };
            let text: string;
            try { text = questionAnswerText(question, values); }
            catch { throw new SessionControlError('operation_rejected', 'An answer is required.'); }
            const clientId = id + ':answer';
            const threadId = queue.threadId;
            if (!await this.available()) {
                questions.setDesktopAnswer(id, undefined);
                throw unavailable();
            }
            const list = await queue.list();
            const thread = await read();
            if (questions.isResolved(id)) return { ok: true, status: 'resolved' };
            if (!this.isReady(id) || !questions.current(id, thread)) throw inactive();

            const previous = list.some(item => item.clientUserMessageId === clientId || item.input.some(part =>
                typeof part.text === 'string' && asyncQuestionReplies(part.text).some(r => r.questionItemId === question.questionItemId)));
            if (previous) {
                questions.setDesktopAnswer(id, 'unconfirmed');
                return { ok: true, status: 'unconfirmed' };
            }
            const queued = !ownsThread() || list.length !== 0;
            const entry: AnswerLedger[string] = { queued, hash: digest(text), started: Date.now(), wakes: 0, nextWake: 0 };
            ledger[clientId] = entry;
            questions.setDesktopAnswer(id, 'sending');
            try {
                await save();
                assertActive();
                if (questions.isResolved(id)) {
                    delete ledger[clientId]; await save();
                    return { ok: true, status: 'resolved' };
                }
                // fsync can span a concurrent native turn. Never reuse the earlier admission check.
                const latest = await read();
                if (!questions.current(id, latest)) {
                    delete ledger[clientId]; await save();
                    if (questions.isResolved(id)) return { ok: true, status: 'resolved' };
                    throw inactive();
                }
                assertActive();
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
                    questions.setDesktopAnswer(id, 'ready');
                    throw error;
                }
                questions.setDesktopAnswer(id, 'unconfirmed');
                return { ok: true, status: 'unconfirmed' };
            }
            // Once accepted, failures in observation or wake must never re-enable submission.
            let status: Status = 'sending';
            if (queued) {
                try {
                    await save();
                    status = await this.reconcile(id, entry, ledger, save);
                } catch { status = 'unconfirmed'; }
            }
            if (questions.isResolved(id)) return { ok: true, status: 'resolved' };
            if (status !== 'resolved') questions.setDesktopAnswer(id, status);
            return { ok: true, status };
        });
    }

    /** Called only after projecting validated native history. */
    async sync(): Promise<void> {
        const { queue, questions } = this.options;
        if (!queue.hasAnswerLedger && !this.pending().length) return;
        await queue.withAnswers(async (ledger, save) => {
            for (const [clientId, entry] of Object.entries(ledger)) {
                const id = clientId.slice(0, -':answer'.length);
                const status = await this.reconcile(id, entry, ledger, save).catch(() => 'unconfirmed' as const);
                if (status !== 'resolved') questions.setDesktopAnswer(id, status);
            }
            const pending = this.pending().filter(p => !p.submitted && !p.desktopAnswer);
            if (!pending.length) return;
            const ready = await this.available();
            for (const { question } of pending) questions.setDesktopAnswer(question.id, ready ? 'ready' : undefined);
        });
    }

    private async reconcile(id: string, entry: AnswerLedger[string], ledger: AnswerLedger, save: () => Promise<void>): Promise<Status> {
        const { queue, questions, client, ownsThread, wake, assertActive, read } = this.options;
        const clientId = id + ':answer';
        // Recheck the binding and the history before late retries, including on
        // restart. A concurrent desktop reply always wins over a queued copy.
        // A different queued message can legitimately open the next turn
        // first. Retire the controls, keep our delivery record until a receipt.
        if (questions.isExpired(id)) {
            if (!entry.retired) { entry.retired = true; await save(); }
            return 'unconfirmed';
        }
        const items = entry.queued ? await queue.list() : [];
        const matches = items.filter(item => item.clientUserMessageId === clientId);
        const item = matches.length === 1 ? matches[0] : undefined;
        const exact = item && (!entry.nativeId || entry.nativeId === item.id) && item.input.length === 1
            && item.input[0].type === 'text' && typeof item.input[0].text === 'string' && digest(item.input[0].text) === entry.hash;
        if (exact && (questions.isResolved(id) || (Date.now() >= entry.nextWake && entry.wakes < wakeDelays.length))) await read();
        if (questions.isResolved(id)) {
            // If another client answered first, withdraw only our unchanged pending copy.
            if (exact && item && entry.nativeId === item.id) {
                assertActive();
                await client.request('thread/queue/delete', { threadId: queue.threadId, queuedSubmissionId: item.id });
            }
            delete ledger[clientId]; await save();
            return 'resolved';
        }
        const now = Date.now();
        if (!entry.queued) return now - entry.started < 8_000 ? 'sending' : 'unconfirmed';
        if (!exact || !item || !questions.current(id)) return 'unconfirmed';
        if (now < entry.nextWake) return 'queued';
        if (entry.wakes >= wakeDelays.length || now - entry.started > 60_000) return items[0] === item ? 'unconfirmed' : 'queued';
        entry.nativeId = item.id;
        entry.nextWake = now + wakeDelays[entry.wakes++];
        await save();
        assertActive();
        if (questions.isResolved(id)) return 'resolved';
        if (!questions.current(id)) return 'unconfirmed';
        // The owner drains the queue in order. Never issue another add or take over the writer.
        if (ownsThread()) await client.request('thread/resume', { threadId: queue.threadId, excludeTurns: true });
        else if (wake) await wake.wake();
        else return 'unconfirmed';
        return 'queued';
    }
}
