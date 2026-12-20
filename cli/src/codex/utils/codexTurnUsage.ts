import type { CodexTurnUsage } from '@hapi/protocol/schemas';
import { record, string } from '../shared/gateway';
import { belongsToRoot } from './codexContextUsage';

function count(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

// Native totals are cumulative snapshots. Cache and reasoning are subsets.
function sessionTokens(raw: unknown, threadId: string): number | undefined {
    const usage = record(raw);
    const input = count(usage.input_tokens);
    const output = count(usage.output_tokens);
    const total = count(usage.total_tokens);
    if (input === undefined || output === undefined || total !== input + output || !belongsToRoot(usage, threadId)) return;
    return total;
}

export class CodexTurnMeter {
    private current?: string;
    private cumulative?: number;
    private start?: number;
    private finished = false;
    private duration?: number;
    private readonly responses = new Set<string>();
    private sum = 0;
    private measured?: CodexTurnUsage;

    constructor(private readonly threadId: string, private readonly trackSession = false) {}

    reset(): void {
        this.cumulative = undefined;
        this.resetTurn();
    }

    private resetTurn(): void {
        this.current = undefined;
        this.start = undefined;
        this.duration = undefined;
        this.finished = false;
        this.responses.clear();
        this.sum = 0;
        this.measured = undefined;
    }

    observe(event: Record<string, unknown>, p: Record<string, unknown>): void {
        if (event.type !== 'event_msg' && event.type !== 'token_usage_record') return;
        if (!belongsToRoot(event, this.threadId) || !belongsToRoot(p, this.threadId)) return;
        if (this.trackSession && event.type === 'event_msg' && p.type === 'token_count') {
            const info = record(p.info);
            if (belongsToRoot(info, this.threadId)) this.observeSession(info.total_token_usage);
            return;
        }
        const id = string(p.turn_id);
        if (!id || id.length > 200) return;
        if (event.type === 'event_msg') {
            if (p.type === 'task_started' && id !== this.current) {
                this.resetTurn();
                this.current = id;
                const seconds = count(p.started_at);
                if (seconds) this.start = count(seconds * 1000);
            }
            if (id === this.current && ['task_complete', 'turn_aborted', 'task_failed'].includes(String(p.type))) {
                this.finished = true;
                this.duration = count(p.duration_ms);
                if (this.measured) this.measured = { ...this.measured, finished: true, durationMs: this.duration };
            }
            return;
        }
        if (p.thread_id !== this.threadId || id !== this.current) return;
        if (this.trackSession) this.observeSession(p.thread_token_usage);
        const total = record(p.turn_token_usage);
        const input = count(total.input_tokens), output = count(total.output_tokens);
        const cached = count(total.cached_input_tokens), reasoning = count(total.reasoning_output_tokens);
        if (input === undefined || output === undefined || count(total.total_tokens) !== input + output
            || (cached !== undefined && cached > input) || (reasoning !== undefined && reasoning > output)) return;
        const response = string(p.response_id);
        const tokens = count(record(p.usage).total_tokens);
        if (response && tokens !== undefined && !this.responses.has(response)) {
            this.responses.add(response);
            this.sum += tokens;
        }
        if (this.measured && input + output < this.measured.input + this.measured.output) return;
        this.measured = {
            turnId: id, input, output, cached, reasoning, startedAt: this.start, finished: this.finished,
            durationMs: this.duration,
            calls: this.sum === input + output && this.responses.size ? this.responses.size : undefined
        };
    }

    private observeSession(raw: unknown): void {
        const total = sessionTokens(raw, this.threadId);
        if (total !== undefined && total >= (this.cumulative ?? 0)) this.cumulative = total;
    }

    get sessionTotal(): number | undefined { return this.cumulative; }
    get value(): CodexTurnUsage | undefined { return this.measured; }
}
