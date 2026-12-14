// Run from the repository root with bun cli/scripts/bench-attached-history.ts.
// Measures checkpoint I/O + comparison on already parsed, synthetic threads.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateAttachedHistory, verifyDesktopHistory } from '../src/codex/shared/attachedHistory';

const desktop = { desktopReader: true } as const;
const activity = (i: number) => ({ id: 'subagent-com-' + i, type: 'subAgentActivity', agentThreadId: 'child-' + i });

function fixture(mib: number) {
    // Four turns per MiB. Exercise a long run spanning the old boundary.
    const turns = Array.from({ length: mib * 4 }, (_, i) => ({
        id: 'turn-' + i, status: 'completed',
        items: Array.from({ length: 32 }, (_, j) => ({
            id: 'message-' + j, type: 'agentMessage', text: 'x'.repeat(8136)
        })) as unknown[]
    }));
    const middle = turns[turns.length / 2];
    middle.items.push(...Array.from({ length: 256 }, (_, i) => activity(i)));
    const next = turns.slice();
    next[next.length / 2] = { ...middle, items: [...middle.items, ...Array.from({ length: 64 }, (_, i) => activity(i + 256))] };
    return { thread: { turns }, appended: { turns: next } };
}

async function median(operation: () => Promise<unknown>, reset?: () => Promise<unknown>) {
    const times: number[] = [];
    for (let i = 0; i < 6; i++) {
        await reset?.();
        const start = performance.now();
        await operation();
        if (i > 0) times.push(performance.now() - start);
    }
    return Number(times.sort((a, b) => a - b)[2].toFixed(2));
}

async function measure(directory: string, mib: number) {
    const file = join(directory, mib + '.json');
    const legacy = join(directory, mib + '-legacy.json');
    const { thread, appended } = fixture(mib);
    const bytes = Buffer.byteLength(JSON.stringify(thread));
    await validateAttachedHistory(file, thread, desktop);
    const snapshot = await readFile(file, 'utf8');
    const rows: { id: string; hash: string }[] = JSON.parse(snapshot);
    await writeFile(legacy, JSON.stringify(rows.map(({ id, hash }) => ({ id, hash }))));
    const ino = (await stat(file)).ino;
    const unchanged = await median(() => validateAttachedHistory(file, thread, desktop));
    const verify = await median(async () => assert.equal((await verifyDesktopHistory(file, appended)).lateAppend, true));
    const verifyLegacy = await median(async () => assert.equal((await verifyDesktopHistory(legacy, appended)).lateAppend, true));
    assert.equal((await stat(file)).ino, ino);
    const save = await median(() => validateAttachedHistory(file, appended, desktop), () => writeFile(file, snapshot));
    assert.equal((await verifyDesktopHistory(file, appended)).lateAppend, false);
    return { MiB: Number((bytes / 2 ** 20).toFixed(2)), turns: rows.length, unchanged, verify, verifyLegacy, save };
}

const directory = await mkdtemp(join(tmpdir(), 'hapi-attached-history-bench-'));
try {
    const results = [];
    for (const mib of [5, 20, 50]) results.push(await measure(directory, mib));
    console.log('Median milliseconds, 5 measured runs after 1 warmup, Bun ' + Bun.version);
    console.table(results);
} finally {
    await rm(directory, { recursive: true, force: true });
}
