import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import { record, string } from './gateway';
import { logger } from '@/ui/logger';

const SnapshotSchema = z.array(z.strictObject({
    id: z.string().min(1),
    hash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
    prefixLength: z.number().int().nonnegative().optional(),
    itemCount: z.number().int().nonnegative().optional()
}).refine(row => row.prefixLength === undefined
    ? row.itemCount === undefined || row.hash !== null
    : row.itemCount === undefined && row.hash !== null));
type Snapshot = z.infer<typeof SnapshotSchema>;
const hashItems = (items: unknown[]) => createHash('sha256').update(JSON.stringify(items)).digest('hex');
export class AttachedHistoryChangedError extends Error {
    constructor() { super('Native history changed outside HAPI; use hapi attach --new-view for a fresh projection'); }
}

async function readSnapshot(file: string): Promise<Snapshot | undefined> {
    try { return SnapshotSchema.parse(JSON.parse(await readFile(file, 'utf8'))); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return undefined;
    }
}

// Legacy snapshots lack the sealed length. Test every possible boundary in
// the trailing run, closing a copy of the SHA state instead of rehashing the
// whole array for every candidate. An earlier activity may already be sealed.
function legacyBoundary(items: unknown[], hash: string): number | undefined {
    let first = items.length;
    while (first > 0 && record(items[first - 1]).type === 'subAgentActivity') first--;
    if (first === items.length) return undefined;
    const prefix = createHash('sha256').update(JSON.stringify(items.slice(0, first)).slice(0, -1));
    let boundary: number | undefined;
    for (let i = first; i < items.length; i++) {
        if (prefix.copy().update(']').digest('hex') === hash) {
            if (boundary !== undefined) return undefined;
            boundary = i;
        }
        if (i) prefix.update(',');
        prefix.update(JSON.stringify(items[i]));
    }
    return boundary;
}

function isLateActivity(items: unknown[], hash: string, count?: number): boolean {
    const start = count ?? legacyBoundary(items, hash);
    if (start === undefined || start >= items.length) return false;
    if (count !== undefined && hashItems(items.slice(0, count)) !== hash) return false;

    // A late item may neither shadow a sealed ID nor reuse another late ID.
    const added = new Set<string>();
    for (let i = items.length - 1; i >= 0; i--) {
        const item = record(items[i]);
        const id = string(item.id);
        if (id && added.has(id)) return false;
        if (i >= start) {
            if (item.type !== 'subAgentActivity' || !id?.trim() || !string(item.agentThreadId)?.trim()) return false;
            added.add(id);
        }
    }
    return true;
}

function compareHistory(thread: unknown, previous: Snapshot, desktopReader: boolean) {
    const turns = record(thread).turns;
    if (!Array.isArray(turns)) throw new Error('Cannot verify attached native history');
    if (turns.length < previous.length) throw new AttachedHistoryChangedError();
    let lateAppend = false;
    let additions = 0;
    const current: Snapshot = turns.map((value, index) => {
        const turn = record(value);
        const id = string(turn.id);
        const { items, status } = turn;
        if (!id || !Array.isArray(items) || typeof status !== 'string'
            || !['completed', 'interrupted', 'failed', 'inProgress'].includes(status)) {
            throw new Error('Cannot verify native turn');
        }
        const before = previous[index];
        if (before && before.id !== id) throw new AttachedHistoryChangedError();
        // A second app-server can see the current writer's unfinished turn as
        // "interrupted" with no completion time. Allow only appends to that
        // last observed item list, and seal it on the first terminal read.
        if (before?.prefixLength !== undefined) {
            if (!desktopReader || index !== previous.length - 1 || items.length < before.prefixLength
                || hashItems(items.slice(0, before.prefixLength)) !== before.hash) throw new AttachedHistoryChangedError();
            if (status === 'inProgress') return before;
        } else if (before?.hash != null) {
            if (status === 'inProgress') throw new AttachedHistoryChangedError();
            const hash = hashItems(items);
            if (hash !== before.hash) {
                if (!desktopReader || status !== 'completed' || !isLateActivity(items, before.hash, before.itemCount)) {
                    throw new AttachedHistoryChangedError();
                }
                lateAppend = true;
                additions++;
            } else if (before.itemCount !== undefined && before.itemCount !== items.length) {
                throw new AttachedHistoryChangedError();
            }
            return desktopReader ? { id, hash, itemCount: items.length } : before;
        }
        if (desktopReader && index === turns.length - 1 && status === 'interrupted'
            && turn.completedAt === null && turn.durationMs == null) {
            return { id, hash: hashItems(items), prefixLength: items.length };
        }
        // Active items may legitimately change. Fence their turn identity now,
        // and seal their content once terminal, rather than forgetting them
        // when the worker detaches midway through generation.
        if (status === 'inProgress') return { id, hash: null };
        return { id, hash: hashItems(items), ...(desktopReader ? { itemCount: items.length } : {}) };
    });
    if (new Set(current.map(turn => turn.id)).size !== current.length) throw new Error('Ambiguous native turn IDs');
    return { current, lateAppend, additions };
}

/** Read-only recovery proof. Never establish a new baseline for a frozen view. */
export async function verifyDesktopHistory(file: string, thread: unknown): Promise<{ lateAppend: boolean }> {
    const previous = await readSnapshot(file);
    if (!previous?.length || previous.some(row => row.hash === null)) throw new Error('Cannot verify desktop history checkpoint');
    const { lateAppend, additions } = compareHistory(thread, previous, true);
    logger.debug('[Codex history] proof', { sealedTurns: previous.length, lateTurns: additions });
    return { lateAppend };
}

/** Desktop callers can reuse the verified item hashes, indexed by turn. Unsealed turns return null. */
export function validateAttachedHistory(file: string, thread: unknown, options: { desktopReader: true }): Promise<readonly (string | null)[]>;
export function validateAttachedHistory(file: string, thread: unknown, options?: { desktopReader: boolean }): Promise<void>;
export async function validateAttachedHistory(file: string, thread: unknown, options?: { desktopReader: boolean }):
    Promise<void | readonly (string | null)[]> {
    const previous = await readSnapshot(file);
    const { current, additions } = compareHistory(thread, previous ?? [], !!options?.desktopReader);
    if (additions || previous?.length !== current.length) logger.debug('[Codex history] verified', { turns: current.length, lateTurns: additions });
    // Populate missing legacy counts with the next real change, without rewriting on each poll.
    if (!previous || current.length !== previous.length || current.some((row, i) =>
        row.hash !== previous[i].hash || row.prefixLength !== previous[i].prefixLength)) {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, JSON.stringify(current), { mode: 0o600, flag: 'wx' });
            await rename(temporary, file);
        } catch (error) {
            await rm(temporary, { force: true }).catch(() => {});
            throw error;
        }
    }
    if (options?.desktopReader) return current.map(row => row.prefixLength === undefined ? row.hash : null);
    return undefined;
}
