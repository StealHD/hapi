import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { verifyDesktopHistory } from './attachedHistory'
import { record, string } from './gateway'

type Reader = { request(method: string, params: unknown): Promise<unknown> }
export type Snapshot = Record<string, unknown>

export function checkpointPath(directory: string, sessionId: string, threadId: string): string {
    return join(directory, sessionId + '-' + createHash('sha256').update(threadId).digest('hex') + '.json')
}

/** Shared pagination rules for normal reads and the read-only recovery phase. */
export async function readNativeHistory(client: Reader, threadId: string, latestOnly = false, preview?: Snapshot): Promise<Snapshot> {
    const head = preview ?? record(record(await client.request('thread/read', { threadId, includeTurns: false })).thread)
    if (head.historyMode !== 'paginated') return record(record(await client.request('thread/read', { threadId, includeTurns: true })).thread)
    const turns: unknown[] = []
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
        const page = record(await client.request('thread/turns/list', latestOnly
            ? { threadId, sortDirection: 'desc', itemsView: 'full', limit: 1 }
            : { threadId, cursor, sortDirection: 'asc', itemsView: 'full' }))
        if (!Array.isArray(page.data)) throw new Error('Invalid Codex history')
        turns.push(...page.data)
        if (latestOnly) break
        cursor = string(page.nextCursor)
        if (cursor && cursors.has(cursor)) throw new Error('Repeated history cursor')
        if (cursor) cursors.add(cursor)
    } while (cursor)
    return { ...head, turns }
}

/**
 * Only an old, demonstrably append-only mismatch in the bound root is repairable.
 * Other native checkpoints may have triggered the same old Hub flag. Authenticate
 * every one of them against the native ancestry, including on multi-page lists.
 */
export async function verifyDesktopTree(client: Reader, directory: string, sessionId: string, threadId: string,
    root: Snapshot): Promise<Map<string, Snapshot>> {
    if (root.id !== threadId) throw new Error('Desktop thread mismatch')
    const file = checkpointPath(directory, sessionId, threadId)
    const proof = await verifyDesktopHistory(file, root)
    if (!proof.lateAppend) throw new Error('No provable late desktop activity')
    const snapshots = new Map([[threadId, root]])
    const remaining = new Set((await readdir(directory)).filter(name =>
        name.startsWith(sessionId + '-') && name.endsWith('.json')).map(name => join(directory, name)))
    if (!remaining.delete(file)) throw new Error('Missing root checkpoint')
    if (!remaining.size) return snapshots
    const parents = new Map<string, string>()
    const cursors = new Set<string>()
    let cursor: string | undefined
    do {
        const page = record(await client.request('thread/list', { ancestorThreadId: threadId, cursor,
            sourceKinds: ['subAgent', 'subAgentReview', 'subAgentCompact', 'subAgentThreadSpawn', 'subAgentOther'] }))
        if (!Array.isArray(page.data)) throw new Error('Invalid child list')
        for (const row of page.data) {
            const id = string(record(row).id)
            const parent = string(record(row).parentThreadId)
            if (id && parent && id !== threadId) {
                if (parents.has(id) && parents.get(id) !== parent) throw new Error('Ambiguous child')
                parents.set(id, parent)
            }
        }
        cursor = string(page.nextCursor)
        if (cursor && cursors.has(cursor)) throw new Error('Repeated child cursor')
        if (cursor) cursors.add(cursor)
    } while (cursor)
    for (const [id, parent] of parents) {
        const childFile = checkpointPath(directory, sessionId, id)
        if (!remaining.has(childFile)) continue
        const seen = new Set([id])
        let ancestor: string | undefined = parent
        while (ancestor && ancestor !== threadId && !seen.has(ancestor)) {
            seen.add(ancestor)
            ancestor = parents.get(ancestor)
        }
        if (ancestor !== threadId) throw new Error('Child outside desktop conversation')
        const child = await readNativeHistory(client, id)
        if (child.id !== id || child.parentThreadId !== parent) throw new Error('Child binding changed')
        await verifyDesktopHistory(childFile, child)
        snapshots.set(id, child)
        remaining.delete(childFile)
    }
    if (remaining.size) throw new Error('Unverified desktop child checkpoint')
    return snapshots
}
