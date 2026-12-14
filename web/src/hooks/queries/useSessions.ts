import { useContext } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { compareSessionSummaries, indexCodexProjects, mergeReadState } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import type { SessionsResponse, SessionSummary } from '@/types/api'
import { preserveNewerPendingRequests } from '@/lib/sessionPatch'
import { queryKeys } from '@/lib/query-keys'
import { RetainedSessionListContext } from '@/lib/app-context'
import { reconcileAttachedJobsFromCache } from './reconcileAttachedJobs'

export type UseSessionsOptions = {
    enabled?: boolean
}

// Project the raw cache on every GET or SSE update. A project removal should
// hide old imports without deleting history or changing the worker's cwd.
export function selectProjectSessions({ sessions, codexProjects, projectIndexHomes }: SessionsResponse): SessionSummary[] {
    if (!codexProjects) return sessions.some(s => s.metadata?.codexDesktop?.projectIndex)
        ? sessions.filter(s => !s.metadata?.codexDesktop?.projectIndex) : sessions
    const machines = new Map(Object.entries(codexProjects).map(([id, catalog]) => [
        id, catalog && { home: catalog.home, projectFor: indexCodexProjects(catalog.projects) }
    ]))
    const visible: SessionSummary[] = []
    for (const session of sessions) {
        const meta = session.metadata
        const catalog = meta?.machineId ? machines.get(meta.machineId) : undefined
        const portable = meta?.machineId && projectIndexHomes?.[meta.machineId]
        if (meta?.codexDesktop?.projectIndex && (!portable || portable !== meta.codexDesktop.home || catalog?.home !== portable)) continue
        if (portable && meta && !meta.codexDesktop?.projectIndex) {
            const project = catalog?.projectFor(meta.worktree?.basePath ?? meta.path, meta.codexDesktop?.projectId)
            visible.push(project ? { ...session, metadata: { ...meta, codexProject: project } } : session)
            continue
        }
        if (!meta || (meta.flavor !== 'codex' && !meta.codexDesktop) || catalog === undefined) {
            visible.push(session)
            continue
        }
        // null is a desktop runner awaiting its first complete catalog.
        if (!catalog || (meta.codexDesktop && meta.codexDesktop.home !== catalog.home)) continue
        const project = catalog.projectFor(meta.worktree?.basePath ?? meta.path, meta.codexDesktop?.projectId)
        if (project) visible.push({ ...session, metadata: { ...meta, codexProject: project } })
    }
    return visible
}

export function useSessions(api: ApiClient | null, options: UseSessionsOptions = {}): {
    sessions: SessionSummary[]
    isLoading: boolean
    error: string | null
    refetch: () => Promise<unknown>
} {
    const queryClient = useQueryClient()
    const retainedList = useContext(RetainedSessionListContext)
    const query = useQuery({
        queryKey: queryKeys.sessions,
        queryFn: async () => {
            if (!api) {
                throw new Error('API unavailable')
            }
            const response = await api.getSessions()
            // SSE may have delivered newer input while this GET was in flight.
            // Retain its monotonic ordering clock, not deleted rows or stale data.
            const current = queryClient.getQueryData<SessionsResponse>(queryKeys.sessions)
            const cached = new Map(current?.sessions.map(s => [s.id, s]))
            const withClocks: SessionsResponse = {
                ...response,
                sessions: response.sessions.map(session => {
                    const prior = cached.get(session.id)
                    return { ...session,
                        ...preserveNewerPendingRequests(prior, session.agentStateVersion),
                        lastUserMessageAt: Math.max(prior?.lastUserMessageAt ?? 0, session.lastUserMessageAt ?? 0) || undefined,
                        contentRevision: Math.max(prior?.contentRevision ?? 0, session.contentRevision ?? 0),
                        readState: mergeReadState(prior?.readState, session.readState)
                    }
                }).sort(compareSessionSummaries)
            }
            return reconcileAttachedJobsFromCache(withClocks, current)
        },
        enabled: Boolean(api) && (options.enabled ?? true),
        // The retained list already observes SSE and invalidations. Opening
        // the project form must not start a second full-list download.
        ...(retainedList ? { refetchOnMount: false } : {}),
        select: selectProjectSessions,
    })

    return {
        sessions: query.data ?? [],
        isLoading: query.isLoading,
        error: query.error instanceof Error ? query.error.message : query.error ? 'Failed to load sessions' : null,
        refetch: query.refetch,
    }
}
