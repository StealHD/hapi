import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { record, string } from './gateway';

const SnapshotSchema = z.array(z.object({
    id: z.string(), hash: z.string().nullable(), prefixLength: z.number().int().nonnegative().optional()
}));
const hashItems = (items: unknown[]) => createHash('sha256').update(JSON.stringify(items)).digest('hex');
export class AttachedHistoryChangedError extends Error {
    constructor() { super('Native history changed outside HAPI; use hapi attach --new-view for a fresh projection'); }
}

/** Durable observed-prefix guard, including rewrites missed while detached. */
export async function validateAttachedHistory(file: string, thread: unknown, options?: { desktopReader: boolean }): Promise<void> {
    const turns = record(thread).turns;
    if (!Array.isArray(turns)) throw new Error('Cannot verify attached native history');
    let previous: z.infer<typeof SnapshotSchema> = [];
    try { previous = SnapshotSchema.parse(JSON.parse(await readFile(file, 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const current = turns.map(record).map((turn, index) => {
        const id = string(turn.id);
        if (!id || !Array.isArray(turn.items) || !['completed', 'interrupted', 'failed', 'inProgress'].includes(String(turn.status))) {
            throw new Error('Cannot verify native turn');
        }
        const before = previous[index];
        if (before && before.id !== id) throw new AttachedHistoryChangedError();
        // A second app-server can see the current writer's unfinished turn as
        // "interrupted" with no completion time. Allow only appends to that
        // last observed item list, and seal it on the first terminal read.
        if (before?.prefixLength !== undefined) {
            if (!options?.desktopReader || index !== previous.length - 1 || turn.items.length < before.prefixLength
                || hashItems(turn.items.slice(0, before.prefixLength)) !== before.hash) throw new AttachedHistoryChangedError();
            if (turn.status === 'inProgress') return before;
        } else if (before?.hash != null) {
            if (turn.status === 'inProgress' || hashItems(turn.items) !== before.hash) throw new AttachedHistoryChangedError();
            return before;
        }
        if (options?.desktopReader && index === turns.length - 1 && turn.status === 'interrupted'
            && turn.completedAt === null && turn.durationMs == null) {
            return { id, hash: hashItems(turn.items), prefixLength: turn.items.length };
        }
        // Active items may legitimately change. Fence their turn identity now,
        // and seal their content once terminal, rather than forgetting them
        // when the worker detaches midway through generation.
        return { id, hash: turn.status === 'inProgress' ? null : hashItems(turn.items) };
    });
    if (new Set(current.map(turn => turn.id)).size !== current.length) throw new Error('Ambiguous native turn IDs');
    if (current.length < previous.length) throw new AttachedHistoryChangedError();
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(current), { mode: 0o600 });
    await rename(temporary, file);
}
