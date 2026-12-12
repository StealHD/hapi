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
    it('defaults to a cross-project list in last-message order', () => {
        expect(readSessionListView()).toEqual({
            layout: 'recent', activityGrouping: 'session', sort: 'last-message', status: 'all', activeFirst: false,
            unreadOnly: false, showCodexWorktrees: false,
        })
    })

    it('falls back to defaults for unknown stored values', () => {
        localStorage.setItem('hapi-session-list-sort', 'activity')
        localStorage.setItem('hapi-session-list-activity-grouping', 'unknown')
        localStorage.setItem('hapi-session-list-status', 'bogus')
        localStorage.setItem('hapi-session-list-show-codex-worktrees', 'bogus')
        expect(readSessionListView()).toEqual(DEFAULT_SESSION_LIST_VIEW)
    })

    it('remembers recent activity grouping independently of project layout and filters', () => {
        const { result } = renderHook(() => useSessionListView())
        act(() => result.current.setView({ status: 'active', sort: 'created', activityGrouping: 'machine' }))
        act(() => result.current.setView({ layout: 'projects' }))
        act(() => result.current.setView({ layout: 'recent' }))
        expect(readSessionListView()).toMatchObject({ activityGrouping: 'machine', sort: 'created', status: 'active' })
        act(() => result.current.setView({ activityGrouping: 'session' }))
        expect(localStorage.getItem('hapi-session-list-activity-grouping')).toBeNull()
        expect(readSessionListView()).toMatchObject({ activityGrouping: 'session', sort: 'created', status: 'active' })
    })

    it('carries the legacy active-only setting over as the Active status', () => {
        localStorage.setItem('hapi-show-active-sessions-only', 'true')
        expect(readSessionListView().status).toBe('active')
    })

    it('persists choices, storing defaults as absent keys', () => {
        const { result } = renderHook(() => useSessionListView())
        act(() => result.current.setView({ layout: 'projects', sort: 'created', status: 'archived', activeFirst: true, unreadOnly: true }))
        expect(result.current.view).toEqual({ layout: 'projects', activityGrouping: 'session', sort: 'created', status: 'archived', activeFirst: true, unreadOnly: true, showCodexWorktrees: false })
        expect(readSessionListView()).toEqual(result.current.view)

        act(() => result.current.setView(DEFAULT_SESSION_LIST_VIEW))
        expect(localStorage.length).toBe(0)
    })

    it('remembers worktree visibility across tabs without changing the default sort', () => {
        const { result } = renderHook(() => useSessionListView())
        act(() => result.current.setView({ showCodexWorktrees: true }))
        expect(readSessionListView().showCodexWorktrees).toBe(true)
        expect(isDefaultSessionListView(result.current.view)).toBe(false)
        expect(effectiveSessionListView(result.current.view).sort).toBe('last-message')
        expect(localStorage.getItem('hapi-session-list-sort')).toBeNull()

        const key = 'hapi-session-list-show-codex-worktrees'
        localStorage.removeItem(key)
        act(() => { window.dispatchEvent(new StorageEvent('storage', { key })) })
        expect(result.current.view).toEqual(DEFAULT_SESSION_LIST_VIEW)
    })

    it('keeps a stored Follow Codex order in the project tree and restores it when returning', () => {
        localStorage.setItem('hapi-session-list-sort', 'codex')
        const { result } = renderHook(() => useSessionListView())
        expect(effectiveSessionListView(result.current.view)).toMatchObject({ layout: 'projects', sort: 'codex' })
        act(() => result.current.setView({ layout: 'recent' }))
        expect(effectiveSessionListView(readSessionListView())).toMatchObject({ layout: 'recent', sort: 'last-message' })
        act(() => result.current.setView({ layout: 'projects' }))
        expect(effectiveSessionListView(readSessionListView())).toMatchObject({ layout: 'projects', sort: 'codex' })
    })

    it('retains an explicitly saved Follow Codex order when preference writes are blocked', () => {
        localStorage.setItem('hapi-session-list-sort', 'codex')
        const { result } = renderHook(() => useSessionListView())
        const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
        try {
            act(() => result.current.setView({ showCodexWorktrees: true }))
            expect(effectiveSessionListView(result.current.view)).toMatchObject({ layout: 'projects', sort: 'codex', showCodexWorktrees: true })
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
