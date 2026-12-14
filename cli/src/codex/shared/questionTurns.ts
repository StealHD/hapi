import { record, string } from './gateway';

type Turn = Record<string, unknown>;
type Cursor = { id: string; retired: Set<string>; ended: boolean };

export function admittedInput(item: Turn): boolean {
    return item.type === 'userMessage' || (item.type === 'steeringUserMessage'
        && (item.status === 'accepted' || item.steerAcknowledged === true));
}

/** Real conversation work advances the answer window. Background bookkeeping never does. */
export function substantive(item: Turn): boolean {
    return admittedInput(item) || Boolean(string(item.type) && ![
        'steeringUserMessage', 'subAgentActivity', 'contextCompaction', 'compaction'
    ].includes(String(item.type)));
}

function hasWork(turn: Turn): boolean {
    return Boolean(string(turn.id)) && turn.pendingUserMessageAdmission !== true &&
        Array.isArray(turn.items) && turn.items.some(item => substantive(record(item)));
}

function ended(turn: Turn): boolean {
    // An independent reader may report a live writer's unfinished turn as interrupted.
    return turn.status === 'failed' || (turn.status === 'interrupted' &&
        !(turn.completedAt === null && turn.durationMs == null));
}

export function latestQuestionTurn(turns: unknown[]): Turn | undefined {
    for (let i = turns.length - 1; i >= 0; --i) {
        const turn = record(turns[i]);
        if (hasWork(turn)) return turn;
    }
    return undefined;
}

/** Separate cursors for root and child threads. Turn IDs are opaque, not sortable clocks. */
export class QuestionTurns {
    private readonly cursors = new Map<string, Cursor>();

    active(thread: string, turn: string): boolean {
        const cursor = this.cursors.get(thread);
        return cursor?.id === turn && !cursor.ended;
    }

    snapshot(thread: string, values: unknown[]): boolean {
        const turns = values.map(record).filter(hasWork);
        const last = turns.at(-1);
        if (!last) return false;
        const id = String(last.id);
        const prev = this.cursors.get(thread);
        if (prev && (prev.retired.has(id) || (prev.id !== id && !turns.some(t => t.id === prev.id)))) return false;
        const retired = prev?.retired ?? new Set<string>();
        for (const turn of turns) if (turn.id !== id) retired.add(String(turn.id));
        this.cursors.set(thread, { id, retired, ended: ended(last) || Boolean(prev?.id === id && prev.ended) });
        return true;
    }

    advance(thread: string, id: string, terminal = false): boolean {
        const prev = this.cursors.get(thread);
        if (prev?.retired.has(id)) return false;
        if (prev?.id === id) {
            if (!terminal || prev.ended) return false;
            prev.ended = true;
            return true;
        }
        const retired = prev?.retired ?? new Set<string>();
        if (prev) retired.add(prev.id);
        this.cursors.set(thread, { id, retired, ended: terminal });
        return true;
    }

    observe(thread: string, turn: Turn): boolean {
        if (!hasWork(turn) && this.cursors.get(thread)?.id !== turn.id) return false;
        return Boolean(string(turn.id)) && this.advance(thread, String(turn.id), ended(turn));
    }
}
