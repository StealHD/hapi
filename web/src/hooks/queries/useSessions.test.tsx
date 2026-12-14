import { createElement, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import type { SessionsResponse, SessionSummary } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { selectProjectSessions, useSessions } from './useSessions'

afterEach(cleanup)

function row(id: string, at: number): SessionSummary {
    return {
        id, createdAt: 1, lastUserMessageAt: at, updatedAt: at,
        active: false, thinking: false, activeAt: 0, metadata: null,
        metadataVersion: 0, agentStateVersion: 0, todosUpdatedAt: 0,
        todoProgress: null, pendingRequestsCount: 0, pendingRequestKinds: [], pendingRequests: [],
        backgroundTaskCount: 0, futureScheduledMessageCount: 0, nextScheduledAt: null,
        attachedJob: null, attachedJobUpdatedAt: 0,
        model: null, effort: null
    }
}

it('limits desktop and imported chats to the official projects for their own Mac and home', () => {
    const home = 'a'.repeat(64)
    const catalog = { home, projects: [{ id: 'p', name: 'Official', roots: ['/work/repo', '/work/second'] }] }
    const make = (id: string, path: string, meta: Partial<NonNullable<SessionSummary['metadata']>> = {}) => ({
        ...row(id, 100), metadata: { machineId: 'mac', flavor: 'codex', path, ...meta }
    })
    const desktop = { home, createdAt: 2, updatedAt: 3 }
    const sessions = [
        make('root', '/work/repo', { codexDesktop: desktop }),
        make('multi', '/work/second/'),
        make('assigned', '/work/repo/sub', { codexDesktop: { ...desktop, projectId: 'p' } }),
        make('child', '/work/repo/sub'),
        make('old-import', '/old/repo', { codexImportedAt: 123 }),
        { ...make('pinned', '/work/other'), pinned: true, active: true },
        make('checkout', '/home/me/.codex/worktrees/ab12/repo', { codexDesktop: { ...desktop, projectId: 'p' } }),
        make('removed', '/work/repo', { codexDesktop: { ...desktop, projectId: 'missing' } }),
        make('different-home', '/work/repo', { codexDesktop: { ...desktop, home: 'b'.repeat(64) } }),
        make('other-host', '/work/other', { machineId: 'server' }),
        make('other-agent', '/work/other', { flavor: 'claude' })
    ]
    const visible = selectProjectSessions({ sessions, codexProjects: { mac: catalog } })
    expect(visible.map(s => s.id)).toEqual(['root', 'multi', 'assigned', 'other-host', 'other-agent'])
    expect(visible[2]?.metadata).toMatchObject({ path: '/work/repo/sub', codexProject: { root: '/work/repo', name: 'Official' } })
    expect(sessions[0]?.metadata.codexProject).toBeUndefined()
    for (const mac of [null, { home, projects: [] }]) {
        expect(selectProjectSessions({ sessions, codexProjects: { mac } }).map(s => s.id)).toEqual(['other-host', 'other-agent'])
    }
    expect(selectProjectSessions({ sessions })).toBe(sessions)
})

it('keeps native HAPI sessions outside the indexed source and drops passive history on opt-out', () => {
    const home = 'a'.repeat(64)
    const native = { ...row('native', 1), metadata: { machineId: 'pc', flavor: 'codex', path: 'C:\\Work\\HAPI-Test' } }
    const passive = { ...row('passive', 2), metadata: { machineId: 'pc', flavor: 'codex', path: 'c:\\work\\repo',
        codexDesktop: { home, createdAt: 1, updatedAt: 2, projectIndex: true as const } } }
    const sessions = [native, passive]
    const catalog = { home, projects: [{ id: 'official', name: 'Official', roots: ['C:\\Work\\Repo'] }] }
    const visible = selectProjectSessions({ sessions, codexProjects: { pc: catalog }, projectIndexHomes: { pc: home } })
    expect(visible.map(s => s.id)).toEqual(['native', 'passive'])
    expect(visible[1]?.metadata?.codexProject?.id).toBe('official')
    expect(selectProjectSessions({ sessions, projectIndexHomes: { pc: null } })).toEqual([native])
})

it('does not let a delayed REST snapshot undo newer user input from SSE', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const initial = { sessions: [row('b', 200), row('a', 100), row('removed', 50)] }
    client.setQueryData(queryKeys.sessions, initial)
    let resolve!: (response: SessionsResponse) => void
    const getSessions = vi.fn(() => new Promise<SessionsResponse>(done => { resolve = done }))
    const api = { getSessions } as unknown as ApiClient
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
    const { result } = renderHook(() => useSessions(api, { enabled: false }), { wrapper })
    await act(async () => {
        const pending = result.current.refetch()
        client.setQueryData(queryKeys.sessions, { sessions: [{ ...row('a', 300), agentStateVersion: 3 }, row('b', 200), row('removed', 50)] })
        resolve({ sessions: [row('b', 200), {
            ...row('a', 100), agentStateVersion: 2, pendingRequestsCount: 1, pendingRequestKinds: ['input'],
            pendingRequests: [{ id: 'codex-async-question:old', kind: 'input', tool: 'request_user_input', since: 1 }],
        }] })
        await pending
    })
    const data = client.getQueryData<SessionsResponse>(queryKeys.sessions)!
    expect(data.sessions.map(s => s.id)).toEqual(['a', 'b'])
    expect(data.sessions[0]!.lastUserMessageAt).toBe(300)
    expect(data.sessions[0]).toMatchObject({ agentStateVersion: 3, pendingRequestsCount: 0, pendingRequestKinds: [], pendingRequests: [] })
})
