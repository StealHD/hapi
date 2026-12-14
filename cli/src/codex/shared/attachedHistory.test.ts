import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { AttachedHistoryChangedError, validateAttachedHistory, verifyDesktopHistory } from './attachedHistory';

const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))); });
async function checkpoint() {
    const home = await mkdtemp(join(tmpdir(), 'hapi-attached-history-')); homes.push(home);
    return join(home, 'checkpoints', 'history.json');
}
const turn = (id: string, text = id, status = 'completed') => ({ id, status, items: [{ id, type: 'agentMessage', text }] });

describe('attached completed-history checkpoint', () => {
    it('follows a Mac writer through empty, partially persisted and completed snapshots without accepting rewrites', async () => {
        const file = await checkpoint();
        const user = { id: 'u', type: 'userMessage', content: ['phone'] };
        const reply = { id: 'r', type: 'agentMessage', text: 'done' };
        const pending = { id: 'b', status: 'interrupted', completedAt: null, durationMs: null };
        const check = (last: unknown) => validateAttachedHistory(file, { turns: [turn('a'), last] }, { desktopReader: true });
        await check({ ...pending, items: [] });
        await check({ ...pending, items: [user] });
        await expect(check({ ...pending, items: [] })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
        await expect(check({ ...pending, items: [{ ...user, content: ['changed'] }, reply] })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
        await check({ ...pending, status: 'inProgress', items: [user] });
        await check({ id: 'b', status: 'completed', completedAt: 10, items: [user, reply] });
        await expect(check({ id: 'b', status: 'completed', items: [user, reply, reply] })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
    });
    it('keeps real interruptions and non-desktop snapshots sealed', async () => {
        for (const [desktopReader, completedAt] of [[true, 42], [false, null]] as const) {
            const file = await checkpoint();
            const last = { ...turn('a', 'stopped', 'interrupted'), completedAt, durationMs: null };
            await validateAttachedHistory(file, { turns: [last] }, { desktopReader });
            await expect(validateAttachedHistory(file, { turns: [{ ...last, items: [...last.items, ...last.items] }] },
                { desktopReader })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
        }
    });
    it('accepts appends and changing in-progress items, sealing terminal content privately', async () => {
        const file = await checkpoint();
        await validateAttachedHistory(file, { turns: [turn('a'), turn('b', 'partial', 'inProgress')] });
        await validateAttachedHistory(file, { turns: [turn('a'), turn('b', 'more', 'inProgress')] });
        expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([expect.objectContaining({ id: 'a', hash: expect.any(String) }), { id: 'b', hash: null }]);
        await validateAttachedHistory(file, { turns: [turn('a'), turn('b'), turn('c', 'stopped', 'interrupted')] });
        expect(JSON.parse(await readFile(file, 'utf8'))).toHaveLength(3);
        expect((await stat(file)).mode & 0o777).toBe(0o600);
    });
    it('does not forget a turn observed before detaching midway through generation', async () => {
        const file = await checkpoint();
        await validateAttachedHistory(file, { turns: [turn('a'), turn('b', 'partial', 'inProgress')] });
        await expect(validateAttachedHistory(file, { turns: [turn('a')] })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
    });
    it.each(['truncate', 'rewrite', 'reorder', 'replace'] as const)('refuses %s, including mutations missed while detached', async kind => {
        const file = await checkpoint();
        await validateAttachedHistory(file, { turns: [turn('a'), turn('b')] });
        const turns = { truncate: [turn('a')], rewrite: [turn('a', 'edited'), turn('b')],
            reorder: [turn('b'), turn('a')], replace: [turn('a'), turn('new')] }[kind];
        await expect(validateAttachedHistory(file, { turns })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
        expect(JSON.parse(await readFile(file, 'utf8'))).toHaveLength(2);
    });
    it('fails closed on malformed native history and corrupt checkpoint files', async () => {
        const file = await checkpoint();
        await expect(validateAttachedHistory(file, {})).rejects.toThrow('verify');
        await expect(validateAttachedHistory(file, { turns: [{ id: 'a', status: 'completed' }] })).rejects.toThrow('verify');
        await expect(validateAttachedHistory(file, { turns: [turn('a'), turn('a')] })).rejects.toThrow('Ambiguous');
        await validateAttachedHistory(file, { turns: [turn('a')] });
        await writeFile(file, '{');
        await expect(validateAttachedHistory(file, { turns: [turn('a')] })).rejects.toThrow();
        expect(await readFile(file, 'utf8')).toBe('{');
    });
});

const desktop = { desktopReader: true } as const;
const activity = (id: string) => ({ id, type: 'subAgentActivity', agentThreadId: 'child', kind: 'wait' });
const digest = (items: unknown[]) => createHash('sha256').update(JSON.stringify(items)).digest('hex');
const legacyRow = (t: { id: string; items: unknown[] }) => ({ id: t.id, hash: digest(t.items) });

describe('desktop history recovery', () => {
    it('proves a late 33rd item in turn 20 of 34 against the old checkpoint, without mutating it', async () => {
        const file = await checkpoint();
        const turns = Array.from({ length: 34 }, (_, i) => turn(String(i + 1)));
        turns[19].items = Array.from({ length: 32 }, (_, i) => turn('message-' + i).items[0]);
        await validateAttachedHistory(file, { turns: turns.slice(0, 20) }, desktop);
        const legacy = JSON.stringify(turns.slice(0, 20).map(legacyRow));
        await writeFile(file, legacy);
        const inode = (await stat(file)).ino;
        expect(await verifyDesktopHistory(file, { turns })).toEqual({ lateAppend: false });
        const parent = { ...turns[19], items: [...turns[19].items, activity('33')] };
        const thread = { turns: [...turns.slice(0, 19), parent, ...turns.slice(20)] };
        expect(await verifyDesktopHistory(file, thread)).toEqual({ lateAppend: true });
        expect(await readFile(file, 'utf8')).toBe(legacy);
        expect((await stat(file)).ino).toBe(inode);

        const hashes = await validateAttachedHistory(file, thread, desktop);
        expect(hashes[19]).toBe(digest(parent.items));
        const saved = JSON.parse(await readFile(file, 'utf8'));
        expect(saved).toHaveLength(34);
        expect(saved[0]).toEqual({ ...legacyRow(turns[0]), itemCount: 1 });
        expect(saved[19]).toEqual({ ...legacyRow(parent), itemCount: 33 });
        expect(await verifyDesktopHistory(file, thread)).toEqual({ lateAppend: false });
        const next = await stat(file);
        expect(next.mode & 0o777).toBe(0o600);
        expect(next.ino).not.toBe(inode);
        await validateAttachedHistory(file, thread, desktop);
        expect((await stat(file)).ino).toBe(next.ino);
        expect(await readdir(dirname(file))).toEqual(['history.json']);
    });

    it.each([false, true])('seals multiple batches, including earlier activities in the prefix (legacy=%s)', async legacy => {
        const file = await checkpoint();
        const first = { ...turn('a'), items: [activity('one')] };
        const middle = { ...turn('b'), items: [...turn('b', '中文 🌍 " , ]').items, activity('two')] };
        const initial = [first, middle, turn('c')];
        await validateAttachedHistory(file, { turns: initial }, desktop);
        if (legacy) await writeFile(file, JSON.stringify(initial.map(legacyRow)));
        const before = await stat(file);
        await validateAttachedHistory(file, { turns: initial }, desktop);
        expect((await stat(file)).ino).toBe(before.ino);
        const expanded = { ...first, items: [...first.items, activity('three'), activity('four')] };
        const more = { ...middle, items: [...middle.items, activity('five')] };
        const thread = { turns: [expanded, more, turn('c')] };
        expect(await verifyDesktopHistory(file, thread)).toEqual({ lateAppend: true });
        await validateAttachedHistory(file, thread, desktop);
        const again = { turns: [expanded, { ...more, items: [...more.items, activity('six')] }, turn('c')] };
        expect(await verifyDesktopHistory(file, again)).toEqual({ lateAppend: true });
        await validateAttachedHistory(file, again, desktop);
        await expect(validateAttachedHistory(file, thread, desktop)).rejects.toBeInstanceOf(AttachedHistoryChangedError);
        const changed = { ...more, items: [...middle.items, { ...activity('five'), kind: 'replacement' }, activity('six'), activity('seven')] };
        await expect(verifyDesktopHistory(file, { turns: [expanded, changed, turn('c')] })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
    });

    it.each([false, true])('refuses every non-append, mixed or ambiguous suffix (legacy=%s)', async legacy => {
        const file = await checkpoint();
        const a = turn('a').items[0];
        const b = turn('b').items[0];
        const late = activity('late');
        const before = { ...turn('a'), items: [a, b] };
        const initial = [before, turn('c')];
        await validateAttachedHistory(file, { turns: initial }, desktop);
        if (legacy) await writeFile(file, JSON.stringify(initial.map(legacyRow)));
        const original = await readFile(file, 'utf8');
        const altered = [
            [a, late], [a, { ...b, text: 'edit' }, late], [b, a, late], [a, late, b], [a, late, b, activity('later')],
            [a, b, late, turn('message').items[0]], [a, b, { ...late, type: 'userMessage' }, activity('later')],
            [a, b, { ...late, type: 'requestUserInput' }], [a, b, null], [a, b, activity('a')], [a, b, late, late],
            [a, b, activity('')], [a, b, { type: 'subAgentActivity', id: 'late' }], [a, b, { ...late, agentThreadId: ' ' }]
        ];
        const good = { ...before, items: [a, b, late] };
        for (const turns of [
            ...altered.map(items => [{ ...before, items }, turn('c')]),
            [good], [good, turn('changed')], [good, turn('c', 'edited')], [turn('c'), good],
            [{ ...good, id: 'new' }, turn('c')], [{ ...good, status: 'inProgress' }, turn('c')],
            [{ ...good, status: 'failed' }, turn('c')], [{ ...good, status: 'interrupted' }, turn('c')]
        ]) {
            await expect(verifyDesktopHistory(file, { turns })).rejects.toBeInstanceOf(AttachedHistoryChangedError);
            await expect(validateAttachedHistory(file, { turns }, desktop)).rejects.toBeInstanceOf(AttachedHistoryChangedError);
        }
        expect(await readFile(file, 'utf8')).toBe(original);
    });

    it('keeps an unfinished prefix distinct from the sealed count and never counts its growth as late', async () => {
        const file = await checkpoint();
        const partial = { ...turn('a', 'partial', 'interrupted'), completedAt: null, durationMs: null };
        expect(await validateAttachedHistory(file, { turns: [partial] }, desktop)).toEqual([null]);
        expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([{ ...legacyRow(partial), prefixLength: 1 }]);
        const finished = { ...partial, status: 'completed', items: [...partial.items, activity('joined')] };
        expect(await verifyDesktopHistory(file, { turns: [finished] })).toEqual({ lateAppend: false });
        expect(await validateAttachedHistory(file, { turns: [finished] }, desktop)).toEqual([digest(finished.items)]);
        expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([{ ...legacyRow(finished), itemCount: 2 }]);
        expect(await validateAttachedHistory(file, { turns: [finished, turn('b', '...', 'inProgress')] }, desktop))
            .toEqual([digest(finished.items), null]);
    });

    it('requires an existing, nonempty, unambiguous proof and never seeds or repairs it during verification', async () => {
        const file = await checkpoint();
        const base = turn('a');
        const row = legacyRow(base);
        const thread = { turns: [{ ...base, items: [...base.items, activity('late')] }] };
        await expect(verifyDesktopHistory(file, thread)).rejects.toThrow();
        await expect(stat(dirname(file))).rejects.toMatchObject({ code: 'ENOENT' });
        await validateAttachedHistory(file, { turns: [base] }, desktop);
        for (const raw of ['{', '[]', ...[
            { id: 'a', hash: null }, { ...row, hash: 'bad' }, { ...row, hash: null, itemCount: 1 },
            { ...row, hash: null, prefixLength: 1 }, { ...row, itemCount: 1, prefixLength: 1 },
            { ...row, itemCount: 0 }, { ...row, itemCount: 2 }, { ...row, itemCount: 1.5 },
            { ...row, itemCount: -1 }, { ...row, itemCount: 3 }, { ...row, unknownLength: 1 }
        ].map(value => JSON.stringify([value]))]) {
            await writeFile(file, raw);
            await expect(verifyDesktopHistory(file, thread)).rejects.toThrow();
            expect(await readFile(file, 'utf8')).toBe(raw);
        }
    });

    it('retains strict attached history checks outside desktop reader mode', async () => {
        const file = await checkpoint();
        const base = turn('a');
        await validateAttachedHistory(file, { turns: [base] });
        expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([legacyRow(base)]);
        const thread = { turns: [{ ...base, items: [...base.items, activity('late')] }] };
        await expect(validateAttachedHistory(file, thread)).rejects.toBeInstanceOf(AttachedHistoryChangedError);
    });
});
