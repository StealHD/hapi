import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import type { Machine, MachineListDirectoryResponse } from '@/types/api'
import { I18nProvider } from '@/lib/i18n-context'
import { WorkspaceBrowser } from './WorkspaceBrowser'

afterEach(cleanup)

it('stops displaying a revoked root when its previous request finishes after revocation', async () => {
    const root = String.raw`\\server\share\项目`
    const listMachineDirectory = vi.fn<ApiClient['listMachineDirectory']>()
    const initial: MachineListDirectoryResponse = {
        success: true, entries: [{ name: 'child', type: 'directory' }]
    }
    let resolveChild!: (result: MachineListDirectoryResponse) => void
    listMachineDirectory.mockResolvedValueOnce(initial)
    listMachineDirectory.mockImplementationOnce(() => new Promise(resolve => { resolveChild = resolve }))
    const api = { listMachineDirectory } as unknown as ApiClient
    const queryClient = new QueryClient()
    const onStartSession = vi.fn()
    const machine: Machine = {
        id: 'pc', namespace: 'test', active: true, activeAt: 0, seq: 0, createdAt: 0, updatedAt: 0,
        metadataVersion: 0, runnerStateVersion: 0, runnerState: null,
        metadata: { platform: 'win32', host: 'PC', happyCliVersion: '0.37.3', workspaceRootsRestricted: true },
    }
    const view = (roots: string[]) => (
        <QueryClientProvider client={queryClient}>
            <I18nProvider>
                <WorkspaceBrowser api={api} machines={[{ ...machine, metadata: { ...machine.metadata!, workspaceRoots: roots } }]}
                    machinesLoading={false} initialMachineId="pc" onStartSession={onStartSession} />
            </I18nProvider>
        </QueryClientProvider>
    )
    const { rerender } = render(view([root]))
    fireEvent.click(await screen.findByRole('button', { name: 'child' }))
    expect(listMachineDirectory).toHaveBeenLastCalledWith('pc', root + '\\child', { includeHidden: false })

    rerender(view([]))
    await act(async () => resolveChild({ success: true, entries: [{ name: 'removed', type: 'directory' }] }))
    expect(screen.getByText('No authorized directories')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'removed' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Start Session' })).toBeNull()
    expect(onStartSession).not.toHaveBeenCalled()
})
