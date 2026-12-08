import { indexCodexProjects, MACHINE_CAPABILITIES } from '@hapi/protocol'
import { CodexDesktopPageSchema, type CodexDesktopPage, type Metadata } from '@hapi/protocol/schemas'
import type { Machine, Session } from '@hapi/protocol/types'
import type { Store } from '../store'
import type { RpcGateway } from './rpcGateway'
import type { SessionCache } from './sessionCache'
import type { MachineCache } from './machineCache'

type Watermark = { catalog: string, latest: number, fullAt: number }
const FULL_SCAN_MS = 5 * 60_000

/** Only a complete scan can establish disappearance. A dropped page cannot hide a row. */
export class DesktopIndex {
    private readonly marks = new Map<string, Watermark>()
    private readonly busy = new Set<string>()
    private readonly retryAt = new Map<string, number>()
    private stopped = false

    constructor(private readonly store: Store, private readonly sessions: SessionCache,
        private readonly rpc: Pick<RpcGateway, 'codexDesktop'> & Partial<Pick<RpcGateway, 'codexProjectIndex'>>,
        private readonly machines: Pick<MachineCache, 'saveCodexProjects'> & Partial<Pick<MachineCache, 'getMachineByNamespace' | 'saveProjectIndexStatus'>>) {}

    stop(): void { this.stopped = true }

    async sync(machine: Machine): Promise<void> {
        const key = JSON.stringify([machine.namespace, machine.id])
        const meta = machine.metadata
        if (!meta || this.stopped || !machine.active || this.busy.has(key)) return
        const home = meta.capabilities?.includes(MACHINE_CAPABILITIES.CodexProjectIndex) ? meta.projectIndexHome : null
        if (!home && !meta.capabilities?.includes(MACHINE_CAPABILITIES.CodexDesktop)) { this.marks.delete(key); return }
        if ((this.retryAt.get(key) ?? 0) > Date.now()) return
        this.busy.add(key)
        try {
            const previous = this.marks.get(key)
            const started = Date.now()
            const seen = new Set<string>()
            const threads = new Map<string, CodexDesktopPage['threads'][number]>()
            let cursor: string | undefined
            let snapshot: string | undefined
            let catalog: Pick<CodexDesktopPage, 'home' | 'projects'>
            let full = !previous || started - previous.fullAt >= FULL_SCAN_MS
            let latest = 0
            do {
                const request = { action: 'index' as const, cursor }
                const page = CodexDesktopPageSchema.parse(home ? await this.rpc.codexProjectIndex!(machine.id, request) : await this.rpc.codexDesktop(machine.id, request))
                if (this.stopped) return
                if (home && (home !== page.home || this.machines.getMachineByNamespace?.(machine.id, machine.namespace)?.metadata?.projectIndexHome !== home)) return
                catalog = { home: page.home, projects: page.projects }
                const current = JSON.stringify(catalog)
                if (snapshot && snapshot !== current) throw new Error('Codex projects changed during scan')
                snapshot = current
                // Adding an old project or moving a root need not bump any chat clock.
                if (snapshot !== previous?.catalog) full = true
                latest = Math.max(latest, page.newest ?? 0)
                for (const thread of page.threads) {
                    if (!threads.has(thread.id)) threads.set(thread.id, thread)
                    latest = Math.max(latest, thread.updatedAt)
                }
                // Read through ties. Native timestamps can have one-second granularity.
                if (!full && previous && page.oldest !== undefined && page.oldest < previous.latest) break
                cursor = page.nextCursor ?? undefined
                if (cursor && seen.has(cursor)) throw new Error('Repeated Codex cursor')
                if (cursor) seen.add(cursor)
            } while (cursor)
            this.merge(machine, catalog, threads, full, Boolean(home))
            if (JSON.stringify(meta.codexProjects) !== snapshot) {
                this.machines.saveCodexProjects(machine, catalog)
            }
            if (full || meta.projectIndexStatus?.state !== 'ready') this.machines.saveProjectIndexStatus?.(machine, catalog.home, 'ready', started)
            this.retryAt.delete(key)
            this.marks.set(key, { catalog: snapshot, latest: full ? latest : Math.max(previous!.latest, latest),
                fullAt: full ? started : previous!.fullAt })
        } catch (error) {
            if (home) {
                this.retryAt.set(key, Date.now() + 30_000)
                this.machines.saveProjectIndexStatus?.(machine, home, 'unavailable')
            }
            throw error
        } finally { this.busy.delete(key) }
    }

    private merge(machine: Machine, { home, projects }: Pick<CodexDesktopPage, 'home' | 'projects'>,
        threads: Map<string, CodexDesktopPage['threads'][number]>, full: boolean, portable: boolean): void {
        const projectFor = indexCodexProjects(projects)
        const existing = new Map<string, Session>()
        for (const row of this.sessions.getSessionsByNamespace(machine.namespace)) {
            const meta = row.metadata
            if (meta?.machineId !== machine.id || meta.flavor !== 'codex' || !meta.codexSessionId
                || meta.codexRuntime?.kind === 'attached' || (meta.codexDesktop && meta.codexDesktop.home !== home)) continue
            if (!existing.has(meta.codexSessionId) || meta.codexDesktop) existing.set(meta.codexSessionId, row)
        }
        for (const { id, cwd, ...fields } of threads.values()) {
            if (!projectFor(cwd, fields.projectId)) continue
            const row = existing.get(id)
            const meta = row?.metadata
            // Keep existing HAPI sessions and legacy desktop transcripts on their original lifecycle.
            if (portable && row && !meta?.codexDesktop?.projectIndex) continue
            const codexDesktop = { home, ...fields, ...(portable || meta?.codexDesktop?.projectIndex ? { projectIndex: true as const } : {}), ...(row?.active && meta?.codexDesktop?.mode ? { mode: meta.codexDesktop.mode } : {}) }
            if (!row) {
                this.sessions.getOrCreateSession('codex-desktop:' + JSON.stringify([machine.id, home, id]), {
                    flavor: 'codex', path: cwd, host: machine.metadata!.host, name: fields.title,
                    machineId: machine.id, codexSessionId: id, codexDesktop
                }, null, machine.namespace)
            } else if (meta && !meta.conversationHistoryDiverged && meta.lifecycleState !== 'archived'
                && meta.path === cwd && (!row.active || meta.codexDesktop)) {
                // Preserve local renames and imported transcripts. Never wake a session to sort it.
                const name = !meta.titleLocked && (!meta.name || meta.name === meta.codexDesktop?.title)
                    ? fields.title ?? meta.name : meta.name
                const before = meta.codexDesktop
                if (!before || before.missing || name !== meta.name || before.updatedAt !== fields.updatedAt
                    || before.createdAt !== fields.createdAt || before.title !== fields.title || before.pin !== fields.pin
                    || before.projectId !== fields.projectId
                    || before.mode !== codexDesktop.mode) this.update(row, { ...meta, name, codexDesktop })
            }
        }
        if (full) for (const [id, row] of existing) {
            const meta = row.metadata
            if (meta?.codexDesktop && projectFor(meta.path, meta.codexDesktop.projectId)
                && !threads.has(id) && !row.active && !meta.codexDesktop.missing) {
                this.update(row, { ...meta, codexDesktop: { ...meta.codexDesktop, missing: true } })
            }
        }
    }

    private update(row: Session, metadata: Metadata): void {
        this.store.sessions.updateSessionMetadata(row.id, metadata, row.metadataVersion, row.namespace, { touchUpdatedAt: false })
        this.sessions.refreshSession(row.id)
    }
}

export async function refreshImportedDesktop(store: Store, engine: import('./syncEngine').SyncEngine,
    machine: Machine, row: Session, threadId: string): Promise<void> {
    const { fetchLocalTranscriptsByIds } = await import('../web/routes/localSessions/fetchLocalTranscripts')
    const { CODEX_LOCAL_SESSION_SOURCE: source } = await import('../web/routes/localSessions/sources')
    const { runLocalImportSync } = await import('../web/routes/localSessions/importLocalTranscript')
    const result = await fetchLocalTranscriptsByIds({ source, engine, machine,
        cwd: row.metadata!.path, sessionIds: [threadId] })
    if (!result.success) throw new Error(result.error)
    const transcript = result.sessions.find(value => value.id === threadId)
    if (!transcript || !('messages' in transcript) || transcript.cwd !== row.metadata!.path) {
        throw new Error('Cannot verify the original Codex history')
    }
    const refreshed = runLocalImportSync({ source, engine, machine, transcript, store,
        namespace: row.namespace, requireExistingId: row.id })
    if (refreshed.error || refreshed.hapiSessionId !== row.id) throw new Error(refreshed.error?.message ?? 'Cannot verify imported chat')
    const current = engine.getSessionByNamespace(row.id, row.namespace)
    if (!current?.metadata || current.active || current.metadata.codexDesktop?.home !== row.metadata!.codexDesktop?.home) {
        throw new Error('Imported Codex chat changed during verification')
    }
    const saved = store.sessions.updateSessionMetadata(row.id, { ...current.metadata, codexLegacyTurns: {} },
        current.metadataVersion, row.namespace, { touchUpdatedAt: false })
    if (saved.result !== 'success') throw new Error('Imported chat was updated concurrently')
    engine.handleRealtimeEvent({ type: 'session-updated', sessionId: row.id })
}
