import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import type { ApiClient } from '@/api/client'
import { getQuickProjectKey, useQuickProjectSession } from '@/hooks/useQuickProjectSession'
import { I18nProvider } from '@/lib/i18n-context'
import type { Machine, SpawnResponse } from '@/types/api'
import { collectQuickProjects, QuickProjectPicker } from './QuickProjectPicker'

afterEach(() => {
    cleanup()
    localStorage.clear()
})

const home = 'a'.repeat(64)
const target = { machineId: 'mac', directory: '/work/repo' }
function makeMachine(id: string, active = true): Machine {
    return {
        id, active, namespace: 'test', seq: 0, createdAt: 0, updatedAt: 0, activeAt: 0,
        metadataVersion: 0, runnerStateVersion: 0, runnerState: null,
        metadata: {
            host: id, platform: 'darwin', happyCliVersion: '0.37.3', projectIndexHome: home,
            codexProjects: { home, projects: [{ id: 'repo', name: 'Repo', roots: ['/work/repo'] }] },
        },
    }
}

function renderQuickLaunch(overrides: Record<string, unknown> = {}) {
    const machine = makeMachine('mac')
    const spawnSession = vi.fn(async (..._args: unknown[]): Promise<SpawnResponse> => ({ type: 'success', sessionId: 'new-chat' }))
    const api = {
        spawnSession,
        getHubSettings: vi.fn(async () => ({ peerSpawnDefaults: { permissionMode: 'default', models: { codex: 'model-from-hub' } } })),
        checkMachinePathsExists: vi.fn(async () => ({ exists: { [target.directory]: true } })),
        getMachineAgentAvailability: vi.fn(async () => ({ agents: [{ agent: 'codex', available: true }] })),
        getMachineCodexModels: vi.fn(async () => ({
            success: true, models: [{ id: 'model-from-hub', isDefault: true, supportedReasoningEfforts: ['high'] }],
        })),
        ...overrides,
    }
    const queryClient = new QueryClient()
    function wrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={queryClient}><I18nProvider>{children}</I18nProvider></QueryClientProvider>
    }
    const onCreated = vi.fn()
    const { result } = renderHook(() => useQuickProjectSession(api as unknown as ApiClient, { mac: machine }, onCreated), { wrapper })
    return { result, api, onCreated }
}

describe('quick project creation', () => {
    it('deduplicates a project by its machine and directory and identifies same-name projects across machines', () => {
        const machines = [makeMachine('mac'), makeMachine('other', false)]
        const projects = collectQuickProjects(machines, [
            { ...target, directory: '/work/repo/', displayName: 'Old name' },
        ])
        expect(projects).toHaveLength(2)
        expect(projects.map(project => project.name)).toEqual(['Repo', 'Repo'])
        const onCreate = vi.fn()
        render(
            <I18nProvider>
                <QuickProjectPicker projects={projects} pending={false} attempts={{}} isLoading={false}
                    machineLabelsById={{ mac: 'Jie', other: 'Laptop' }} onCreate={onCreate} />
            </I18nProvider>
        )
        expect(screen.getByRole('button', { name: /Repo Laptop/ })).toBeDisabled()
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search projects' }), { target: { value: 'Jie' } })
        expect(screen.queryByRole('button', { name: /Repo Laptop/ })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: /Repo Jie/ }))
        expect(onCreate).toHaveBeenCalledWith(target)
    })

    it('shows both Windows roots and revokes their shortcuts when the effective scope becomes empty', () => {
        const first = String.raw`D:\项目\Repo`
        const second = String.raw`E:\Workspace\Repo`
        const windows = makeMachine('StealGM')
        windows.metadata = {
            ...windows.metadata!,
            platform: 'win32',
            workspaceRootsRestricted: true,
            workspaceRoots: [first, second],
            codexProjects: { home, projects: [{ id: 'repo', name: 'Repo', roots: [first, second] }] },
        }
        const mac = makeMachine('mac')
        const onCreate = vi.fn()
        const renderPicker = () => (
            <I18nProvider>
                <QuickProjectPicker projects={collectQuickProjects([windows, mac], [])} pending={false} attempts={{}} isLoading={false}
                    machineLabelsById={{ mac: 'Jie' }} onCreate={onCreate} />
            </I18nProvider>
        )
        const { rerender } = render(renderPicker())
        const windowsProjects = screen.getAllByRole('button', { name: /Repo StealGM/ })
        expect(windowsProjects).toHaveLength(2)
        expect(windowsProjects[0]).toBeEnabled()
        fireEvent.click(windowsProjects[1])
        expect(onCreate).toHaveBeenLastCalledWith({ machineId: 'StealGM', directory: second })

        windows.metadata = { ...windows.metadata, workspaceRoots: [] }
        rerender(renderPicker())
        screen.getAllByRole('button', { name: /Repo StealGM/ }).forEach(button => expect(button).toBeDisabled())
        expect(screen.getByRole('button', { name: /Repo Jie/ })).toBeEnabled()
        expect(screen.getAllByText('No authorized directories')).toHaveLength(2)
    })

    it('creates exactly one fresh simple chat with Codex defaults and requires an existing folder', async () => {
        const { result, api, onCreated } = renderQuickLaunch()
        await act(async () => {
            await Promise.all([result.current.create(target), result.current.create(target)])
        })
        expect(api.spawnSession).toHaveBeenCalledOnce()
        expect(api.spawnSession.mock.calls[0]).toEqual([
            'mac', '/work/repo', 'codex', 'model-from-hub', undefined, undefined, 'simple',
            undefined, undefined, 'default', undefined, undefined, undefined, undefined, false,
        ])
        expect(onCreated).toHaveBeenCalledWith('new-chat')
    })

    it('keeps a stale directory selected with an inline error and does not spawn', async () => {
        const { result, api } = renderQuickLaunch({
            checkMachinePathsExists: async () => ({ exists: { [target.directory]: false } }),
        })
        await act(async () => { await result.current.create(target) })
        expect(api.spawnSession).not.toHaveBeenCalled()
        expect(result.current.attempts[getQuickProjectKey(target)]).toEqual({
            state: 'failed',
            message: 'The project folder no longer exists on this machine.',
        })
    })

    it('does not retry a spawn when the Hub could not confirm the outcome', async () => {
        const spawnSession = vi.fn(async () => ({ type: 'error', message: 'runner timed out' }))
        const { result, onCreated } = renderQuickLaunch({ spawnSession })
        await act(async () => { await result.current.create(target) })
        expect(result.current.attempts[getQuickProjectKey(target)]?.state).toBe('unconfirmed')
        await act(async () => { await result.current.create(target) })
        expect(spawnSession).toHaveBeenCalledOnce()
        expect(onCreated).not.toHaveBeenCalled()
    })
})
