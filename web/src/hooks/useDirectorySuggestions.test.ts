import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useDirectorySuggestions } from './useDirectorySuggestions'
import { updateSessionListView } from './useSessionListView'

afterEach(() => {
    cleanup()
    localStorage.clear()
})

it('filters automatic checkout suggestions while retaining explicit recents and manual worktrees', () => {
    const checkout = '/Users/me/.codex/worktrees/ab12/app'
    const recent = '/Users/me/.codex/worktrees/ef34/app'
    const sessions = [
        { metadata: { flavor: 'codex', machineId: 'mac', path: checkout } },
        { metadata: { flavor: 'codex', machineId: 'other', path: '/other' } },
        { metadata: {
            flavor: 'codex', machineId: 'mac', path: '/work/feature',
            worktree: { basePath: '/work/app', branch: 'feature', name: 'feature' }
        } }
    ]
    const { result } = renderHook(() => useDirectorySuggestions('mac', sessions, [recent]))
    expect(result.current).toEqual([recent, '/work/app', '/work/feature'])
    act(() => updateSessionListView({ showCodexWorktrees: true }))
    expect(result.current).toEqual([recent, checkout, '/work/app', '/work/feature'])
})
