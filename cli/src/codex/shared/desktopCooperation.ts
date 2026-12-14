import { createHash, randomUUID } from 'node:crypto'
import { join, isAbsolute } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { indexCodexProjects, isCodexWorktreePath } from '@hapi/protocol'
import { CodexDesktopRequestSchema, type CodexDesktopPage, type CodexDesktopRequest, type DesktopHistoryProof } from '@hapi/protocol/schemas'
import { bootstrapExistingSession } from '@/agent/sessionFactory'
import { ApiClient } from '@/api/api'
import { readSettings } from '@/persistence'
import { spawnHappyCLI } from '@/utils/spawnHappyCLI'
import { initializeToken } from '@/ui/tokenInit'
import { logger } from '@/ui/logger'
import { CodexAppServerClient } from '../codexAppServerClient'
import { codexHome, runtimeDirectory } from './registry'
import { desktopEndpoint } from './desktopAdapter'
import { desktopBinary, desktopEnabled } from './desktopConfig'
import { nonUserDesktopIds } from './desktopSources'
import { initializeSharedClient } from './launch'
import { record, string } from './gateway'
import { loadedThreadIds, requireLoadedThread } from './attached'
import { AttachedHistoryChangedError, validateAttachedHistory } from './attachedHistory'
import { SharedCodexRoot } from './root'
import { createDesktopWake } from './desktopWake'
import { SessionControlError } from '@hapi/protocol/rpcMethods'
import { checkpointPath, readNativeHistory, verifyDesktopTree, type Snapshot } from './desktopHistory'
import { awaitDesktopActivation, DesktopWorkerGate } from './desktopWorkerGate'

type DesktopOpen = Exclude<CodexDesktopRequest, { action: 'index' }>
const historyDirectory = () => join(runtimeDirectory(), 'desktop-history')
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const homeKey = () => digest(codexHome())

export function desktopThread(value: unknown): CodexDesktopPage['threads'][number] | undefined {
    const t = record(value)
    if (!z.string().uuid().safeParse(t.id).success || typeof t.cwd !== 'string' || !isAbsolute(t.cwd)
        || t.ephemeral === true || t.parentThreadId || t.attachedToThreadId || t.archived || t.archivedAt
        || (t.threadSource != null && t.threadSource !== 'user')
        || !['vscode', 'cli', 'appServer'].includes(String(t.source))
        || typeof t.updatedAt !== 'number' || typeof t.createdAt !== 'number') return
    return { id: t.id as string, cwd: t.cwd, updatedAt: t.updatedAt * 1000, createdAt: t.createdAt * 1000,
        projectId: string(t.projectId) || undefined,
        title: string(t.name)?.trim() || undefined,
        pin: typeof t.pinOrder === 'number' ? t.pinOrder : t.isPinned === true ? 0 : undefined }
}

type DesktopReader = { request(method: string, params: unknown): Promise<unknown> }
const projectPage = z.object({
    data: z.array(z.object({
        id: z.string().min(1), name: z.string(),
        roots: z.array(z.object({ path: z.string().refine(isAbsolute) }))
    })),
    nextCursor: z.string().min(1).nullish()
})

// Only publish a complete catalog. Skipping a bad page could hide real
// projects and leave older imports indistinguishable from unassigned chats.
export async function readDesktopProjects(client: DesktopReader, allowed: (path: string) => Promise<boolean>) {
    const projects: CodexDesktopPage['projects'] = []
    const cursors = new Set<string>()
    const ids = new Set<string>()
    let cursor: string | undefined
    do {
        const page = projectPage.parse(await client.request('project/list', { cursor, limit: 100, sortKey: 'position' }))
        for (const project of page.data) {
            if (ids.has(project.id)) throw new Error('Repeated Codex project')
            ids.add(project.id)
            const roots: string[] = []
            for (const { path } of project.roots) {
                if (!isCodexWorktreePath(path) && await allowed(path)) roots.push(path)
            }
            if (roots.length) projects.push({ id: project.id, name: project.name, roots })
        }
        cursor = page.nextCursor ?? undefined
        if (cursor && cursors.has(cursor)) throw new Error('Repeated Codex project cursor')
        if (cursor) cursors.add(cursor)
    } while (cursor)
    return projects
}

export async function readProjectPage(client: DesktopReader, home: string, cursor: string | undefined,
    allowed: (cwd: string) => Promise<boolean>, catalog?: CodexDesktopPage['projects']): Promise<CodexDesktopPage> {
    const projects = catalog ?? await readDesktopProjects(client, allowed)
    const projectFor = indexCodexProjects(projects)
    const page = record(await client.request('thread/list', { cursor, limit: 100, archived: false, useStateDbOnly: true,
        sortKey: 'updated_at', sortDirection: 'desc', modelProviders: [] }))
    if (!Array.isArray(page.data)) throw new Error('Invalid Codex thread page')
    const threads: CodexDesktopPage['threads'] = []
    const roots = new Map<string, boolean>()
    const unknown: string[] = []
    for (const value of page.data) {
        const t = desktopThread(value)
        if (!t || !projectFor(t.cwd, t.projectId)) continue
        if (!roots.has(t.cwd)) roots.set(t.cwd, await allowed(t.cwd))
        if (!roots.get(t.cwd)) continue
        threads.push(t)
        if (record(value).threadSource == null) unknown.push(t.id)
    }
    const excluded = await nonUserDesktopIds(home, unknown)
    const oldest = record(page.data.at(-1)).updatedAt
    const newest = record(page.data[0]).updatedAt
    return { home: digest(home), projects, threads: threads.filter(t => !excluded.has(t.id)), nextCursor: string(page.nextCursor),
        newest: typeof newest === 'number' ? newest * 1000 : undefined,
        oldest: typeof oldest === 'number' ? oldest * 1000 : undefined }
}

// Reuse a reader for pagination and deltas. It never resumes or subscribes to a thread.
let reader: CodexAppServerClient | undefined
async function readIndex(cursor: string | undefined, allowed: (cwd: string) => Promise<boolean>): Promise<CodexDesktopPage> {
    const client = reader ??= new CodexAppServerClient({ binary: desktopBinary })
    try {
        if (!client.isInitialized()) await initializeSharedClient(client)
        return await readProjectPage(client, codexHome(), cursor, allowed)
    } catch (error) {
        reader = undefined
        await client.disconnect({ gracefulTimeoutMs: 2000 })
        throw error
    }
}

const workers = new DesktopWorkerGate()

export async function desktopRequest(raw: unknown, allowed: (cwd: string) => Promise<boolean>): Promise<CodexDesktopPage | boolean | DesktopHistoryProof> {
    if (!desktopEnabled()) throw new Error('Desktop cooperation is disabled')
    const request = CodexDesktopRequestSchema.parse(raw)
    if (request.action === 'index') return readIndex(request.cursor, allowed)
    if (request.home !== homeKey()) throw new Error('Wrong Codex home')
    return workers.run(request, async () => {
        const cwd = await checkBinding(request)
        if (!await allowed(cwd)) throw new Error('Outside workspace roots')
        return cwd
    }, cwd => spawnHappyCLI(['__desktop-worker', JSON.stringify(request)], {
        cwd, stdio: [request.action === 'verify-history' ? 'pipe' : 'ignore', 'pipe', 'ignore'],
        env: { HAPI_CODEX_APP_SERVER_BIN: desktopBinary }
    }))
}

async function checkBinding(request: DesktopOpen, confirmedVersion?: number): Promise<string> {
    const row = await (await ApiClient.create()).getSession(request.sessionId)
    const m = row.metadata
    const verifying = request.action === 'verify-history'
    if (row.id !== request.sessionId || row.active || !m || m.flavor !== 'codex' || m.machineId !== (await readSettings()).machineId
        || (confirmedVersion !== undefined && row.metadataVersion !== confirmedVersion)
        || m.codexSessionId !== request.threadId || m.codexDesktop?.home !== request.home
        || m.codexDesktop.missing || m.codexDesktop.projectIndex || m.codexDesktopHistoryBlocked || m.lifecycleState === 'archived'
        || Boolean(m.conversationHistoryDiverged) !== verifying || (verifying && request.metadataVersion !== row.metadataVersion)
        || m.codexRuntime?.kind === 'attached' || request.home !== homeKey()) throw new Error('Desktop binding mismatch')
    return m.path
}

async function checkNative(thread: unknown, threadId: string, cwd: string) {
    const native = desktopThread(thread)
    if (!native || native.id !== threadId || native.cwd !== cwd) throw new Error('Native identity or project changed')
    if (record(thread).threadSource == null && (await nonUserDesktopIds(codexHome(), [threadId])).has(threadId)) {
        throw new Error('Cannot resume an automated Codex thread')
    }
}

async function prepareRecovery(request: Extract<DesktopOpen, { action: 'verify-history' }>, cwd: string) {
    // This phase must not materialize a session, write a checkpoint, subscribe,
    // resume the thread, or dispatch anything from its input queue.
    const client = new CodexAppServerClient({ binary: desktopBinary, cwd })
    try {
        await initializeSharedClient(client)
        const root = await readNativeHistory(client, request.threadId)
        await checkNative(root, request.threadId, cwd)
        return await verifyDesktopTree(client, historyDirectory(), request.sessionId, request.threadId, root)
    } finally { await client.disconnect({ gracefulTimeoutMs: 2000 }) }
}

async function loadedEndpoint(threadId: string): Promise<string | undefined> {
    const endpoint = await desktopEndpoint()
    if (!endpoint) return
    const client = new CodexAppServerClient({ endpoint })
    try {
        await initializeSharedClient(client)
        for await (const id of loadedThreadIds(client)) if (id === threadId) return endpoint
        return undefined
    } finally { await client.disconnect() }
}

export async function runDesktopWorker(raw: string): Promise<void> {
    const request = CodexDesktopRequestSchema.parse(JSON.parse(raw))
    if (request.action === 'index' || !desktopEnabled()) throw new Error('Invalid desktop worker request')
    await initializeToken()
    const { sessionId, threadId } = request
    const cwd = await checkBinding(request)
    const launchDirectory = await realpath(process.env.HAPI_INVOKED_CWD ?? process.cwd())
    if (await realpath(cwd) !== launchDirectory
        || !(await stat(cwd)).isDirectory()) throw new Error('Workspace changed')
    let verified: Map<string, Snapshot> | undefined
    if (request.action === 'verify-history') {
        verified = await prepareRecovery(request, cwd)
        await awaitDesktopActivation(request.attemptId)
        const confirmed = await checkBinding({ action: 'open', threadId, sessionId, home: request.home, attemptId: request.attemptId },
            request.metadataVersion + 1)
        if (confirmed !== cwd || await realpath(confirmed) !== launchDirectory) throw new Error('Workspace changed')
    }
    const [endpoint, replayIds] = await Promise.all([
        loadedEndpoint(threadId), ApiClient.create().then(api => api.desktopReplayIds(sessionId))
    ])
    const bootstrap = await bootstrapExistingSession({ sessionId, flavor: 'codex', startedBy: 'runner',
        workingDirectory: cwd, reportStarted: false, exportSessionEnv: false })
    let stopping = false
    const stop = () => { stopping = true }
    const root: SharedCodexRoot = new SharedCodexRoot(bootstrap, {
        directory: join(runtimeDirectory(), 'queues'), generation: randomUUID(), endpoint: endpoint ?? '',
        attached: true, desktop: endpoint ? 'desktop' : 'view',
        desktopWake: createDesktopWake(threadId, codexHome()), desktopReplayIds: replayIds,
        validateDesktopAnswer: async thread => {
            const meta = bootstrap.session.getMetadata()
            const native = desktopThread(thread)
            if (!native || native.id !== threadId || native.cwd !== cwd || meta?.codexSessionId !== threadId
                || meta.machineId !== (await readSettings()).machineId || meta.path !== cwd
                || meta.codexDesktop?.home !== request.home || request.home !== homeKey()
                || meta.codexDesktop.missing || meta.conversationHistoryDiverged || meta.lifecycleState === 'archived'
                || (thread.threadSource == null && (await nonUserDesktopIds(codexHome(), [threadId])).has(threadId))) {
                throw new SessionControlError('permission_thread_unavailable', 'The desktop conversation has changed.')
            }
        },
        beforeSubscribe: id => requireLoadedThread(root.client, id),
        settingsFor: () => undefined,
        create: async () => { throw new Error('Create new threads from the session list') },
        end: async () => stop(),
        validateHistory: async (id, history) => {
            try {
                return await validateAttachedHistory(checkpointPath(historyDirectory(), sessionId, id),
                    history, { desktopReader: true })
            } catch (error) {
                if (error instanceof AttachedHistoryChangedError) {
                    bootstrap.session.updateMetadata(meta => ({ ...meta, conversationHistoryDiverged: true, codexDesktopHistoryBlocked: true }))
                }
                stop()
                throw error
            }
        }
    })
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    try {
        await root.prepare()
        const thread = record(await root.client.request('thread/read', { threadId, includeTurns: false })).thread
        await checkNative(thread, threadId, cwd)
        await root.bind(threadId, { thread }, !!endpoint, verified)
        verified?.clear()
        await root.activate()
        if (!await root.session.flush()) throw new Error('Cannot confirm desktop worker readiness')
        process.stdout.write('HAPI_DESKTOP_READY\n')
        let poll = 0
        let failedIdleCheck = false
        while (!stopping) {
            await delay(750)
            if (stopping) break
            if (root.desktopMode === 'queue' || root.desktopMode === 'view') {
                poll++
                if (poll % 5 === 0 && await loadedEndpoint(threadId)) break
                if (root.desktopMode === 'queue' || poll % 5 === 0) await root.pollDesktop()
            }
            // Only HAPI's own engine is released on turn completion. A read subscription
            // can time out independently without interrupting the desktop.
            if (root.desktopMode === 'background' || root.desktopViewExpired) {
                try {
                    if (await root.canReleaseDesktop()) break
                    failedIdleCheck = false
                } catch (error) {
                    // An unavailable status or queue is not evidence that a child has finished.
                    if (!failedIdleCheck) logger.warn('[Codex desktop] cannot confirm idle state', error)
                    failedIdleCheck = true
                    if (!root.client.isInitialized()) break
                    await delay(3000)
                }
            }
        }
    } finally {
        await root.close(false)
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
    }
}
