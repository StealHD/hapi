import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    DEFAULT_SESSION_LIST_VIEW,
    effectiveSessionListView,
    isDefaultSessionListView,
    readSessionListView,
    useSessionListView
} from './useSessionListView'

afterEach(() => {
    localStorage.clear()
})

describe('useSessionListView', () => {
    it('defaults to last-message order, all sessions and active first', () => {
        expect(readSessionListView()).toEqual({ sort: 'last-message', status: 'all', activeFirst: true, unreadOnly: false, showCodexWorktrees: false })
    })

    it('falls back to defaults for unknown stored values', () => {
        localStorage.setItem('hapi-session-list-sort', 'activity')
        localStorage.setItem('hapi-session-list-status', 'bogus')
        localStorage.setItem('hapi-session-list-show-codex-worktrees', 'bogus')
        expect(readSessionListView()).toEqual(DEFAULT_SESSION_LIST_VIEW)
    })

    it('carries the legacy active-only setting over as the Active status', () => {
        localStorage.setItem('hapi-show-active-sessions-only', 'true')
        expect(readSessionListView().status).toBe('active')
    })

    it('persists choices, storing defaults as absent keys', () => {
        const { result } = renderHook(() => useSessionListView())
        act(() => result.current.setView({ sort: 'created', status: 'archived', activeFirst: false, unreadOnly: true }))
        expect(result.current.view).toEqual({ sort: 'created', status: 'archived', activeFirst: false, unreadOnly: true, showCodexWorktrees: false })
        expect(readSessionListView()).toEqual(result.current.view)

        act(() => result.current.setView({ sort: 'last-message', status: 'all', activeFirst: true, unreadOnly: false }))
        expect(localStorage.length).toBe(0)
    })

    it('remembers worktree visibility across tabs without changing the automatic Codex sort', () => {
        const { result } = renderHook(() => useSessionListView(true))
        act(() => result.current.setView({ showCodexWorktrees: true }))
        expect(readSessionListView().showCodexWorktrees).toBe(true)
        expect(isDefaultSessionListView(result.current.view)).toBe(false)
        expect(effectiveSessionListView(result.current.view, true).sort).toBe('codex')
        expect(localStorage.getItem('hapi-session-list-sort')).toBeNull()

        const key = 'hapi-session-list-show-codex-worktrees'
        localStorage.removeItem(key)
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
        expect(result.current.view).toEqual(DEFAULT_SESSION_LIST_VIEW)
    })

    it('retains Follow Codex when the browser blocks preference writes', () => {
        const { result } = renderHook(() => useSessionListView(true))
        const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
        try {
            act(() => result.current.setView({ showCodexWorktrees: true }))
            expect(effectiveSessionListView(result.current.view, true)).toMatchObject({ sort: 'codex', showCodexWorktrees: true })
        } finally {
            write.mockRestore()
            act(() => result.current.setView({ showCodexWorktrees: false }))
        }
    })

    it('persists the unread-only filter, off by default', () => {
        expect(readSessionListView().unreadOnly).toBe(false)
        const { result } = renderHook(() => useSessionListView())
        act(() => result.current.setView({ unreadOnly: true }))
        expect(localStorage.getItem('hapi-session-list-unread-only')).toBe('true')
        expect(readSessionListView().unreadOnly).toBe(true)
        act(() => result.current.setView({ unreadOnly: false }))
        expect(localStorage.length).toBe(0)
    })
})
