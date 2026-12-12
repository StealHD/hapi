import { accountKey, accountStorage } from '@/lib/accountStorage'
import { useSyncExternalStore } from 'react'

/**
 * The session list and menu share sort and filter preferences across tabs.
 */
export type SessionListSort = 'last-message' | 'created' | 'codex'
export type SessionListLayout = 'recent' | 'projects'
export type SessionActivityGrouping = 'session' | 'machine'
export type SessionListStatus = 'all' | 'active' | 'archived'

export type SessionListView = {
    layout: SessionListLayout
    activityGrouping: SessionActivityGrouping
    sort: SessionListSort
    status: SessionListStatus
    activeFirst: boolean
    unreadOnly: boolean
    showCodexWorktrees: boolean
}

export const DEFAULT_SESSION_LIST_VIEW: SessionListView = {
    layout: 'recent',
    activityGrouping: 'session',
    sort: 'last-message',
    status: 'all',
    activeFirst: false,
    unreadOnly: false,
    showCodexWorktrees: false
}

const LAYOUT_KEY = 'hapi-session-list-layout'
const ACTIVITY_GROUPING_KEY = 'hapi-session-list-activity-grouping'
const SORT_KEY = 'hapi-session-list-sort'
const STATUS_KEY = 'hapi-session-list-status'
const ACTIVE_FIRST_KEY = 'hapi-session-list-active-first'
const UNREAD_ONLY_KEY = 'hapi-session-list-unread-only'
const SHOW_CODEX_WORKTREES_KEY = 'hapi-session-list-show-codex-worktrees'
// Pre-status "Show active sessions only" setting; read once as the default status.
const LEGACY_ACTIVE_ONLY_KEY = 'hapi-show-active-sessions-only'
const VIEW_KEYS = [LAYOUT_KEY, ACTIVITY_GROUPING_KEY, SORT_KEY, STATUS_KEY, ACTIVE_FIRST_KEY, UNREAD_ONLY_KEY, SHOW_CODEX_WORKTREES_KEY, LEGACY_ACTIVE_ONLY_KEY]

const SORTS: readonly SessionListSort[] = ['last-message', 'created', 'codex']
const STATUSES: readonly SessionListStatus[] = ['all', 'active', 'archived']

function safeGetItem(key: string): string | null {
    try {
        return typeof localStorage === 'undefined' ? null : accountStorage(localStorage).getItem(key)
    } catch {
        return null
    }
}

function safeSetItem(key: string, value: string | null): boolean {
    try {
        if (typeof localStorage === 'undefined') return false
        if (value === null) accountStorage(localStorage).removeItem(key)
        else accountStorage(localStorage).setItem(key, value)
        return true
    } catch {
        return false
    }
}

export function effectiveSessionListView(view: SessionListView, hasDesktop = false): SessionListView {
    if (view.layout === 'recent') {
        return view.sort === 'codex' ? { ...view, sort: 'last-message' } : view
    }
    if (view.sort === 'codex' || (hasDesktop && !safeGetItem(SORT_KEY) && !unsaved)) {
        return { ...view, sort: 'codex', activeFirst: false }
    }
    return view
}

export function readSessionListView(): SessionListView {
    const sort = safeGetItem(SORT_KEY)
    const storedLayout = safeGetItem(LAYOUT_KEY)
    // An explicitly saved Codex order belongs in the project tree. A
    // device supporting Codex is not itself a saved layout preference.
    const layout = storedLayout === 'recent' || storedLayout === 'projects'
        ? storedLayout
        : sort === 'codex' ? 'projects' : DEFAULT_SESSION_LIST_VIEW.layout
    const status = safeGetItem(STATUS_KEY)
    const activeFirst = safeGetItem(ACTIVE_FIRST_KEY)
    const unreadOnly = safeGetItem(UNREAD_ONLY_KEY)
    return {
        layout,
        activityGrouping: safeGetItem(ACTIVITY_GROUPING_KEY) === 'machine' ? 'machine' : 'session',
        sort: SORTS.includes(sort as SessionListSort) ? sort as SessionListSort : DEFAULT_SESSION_LIST_VIEW.sort,
        status: STATUSES.includes(status as SessionListStatus)
            ? status as SessionListStatus
            : safeGetItem(LEGACY_ACTIVE_ONLY_KEY) === 'true' ? 'active' : DEFAULT_SESSION_LIST_VIEW.status,
        activeFirst: activeFirst === null ? layout === 'projects' : activeFirst === 'true',
        unreadOnly: unreadOnly === null ? DEFAULT_SESSION_LIST_VIEW.unreadOnly : unreadOnly === 'true',
        showCodexWorktrees: safeGetItem(SHOW_CODEX_WORKTREES_KEY) === 'true'
    }
}

// Snapshots are cached per raw storage value so useSyncExternalStore sees a
// stable object, while any storage change (another tab, a cleared store) is
// still picked up on the next read.
let current: { raw: string; view: SessionListView } | null = null
// Choices made while storage is unavailable still apply for this page.
let unsaved: SessionListView | null = null
const listeners = new Set<() => void>()

function getSnapshot(): SessionListView {
    if (unsaved) return unsaved
    const raw = VIEW_KEYS.map(safeGetItem).join('\u0000')
    if (current?.raw !== raw) current = { raw, view: readSessionListView() }
    return current.view
}

function emit(): void {
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    const onStorage = (event: StorageEvent) => {
        if (event.key !== null && !VIEW_KEYS.some(key => accountKey(key) === event.key)) return
        emit()
    }
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage)
    return () => {
        listeners.delete(listener)
        if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage)
    }
}

export function updateSessionListView(patch: Partial<SessionListView>): void {
    const previous = getSnapshot()
    const next: SessionListView = { ...previous, ...patch, ...(patch.sort === 'codex' ? { layout: 'projects' } : {}) }
    // Keep a user's explicit Recent layout when their Project sort is Codex.
    let saved = true
    if (patch.activityGrouping !== undefined) {
        saved = safeSetItem(ACTIVITY_GROUPING_KEY, next.activityGrouping === 'machine' ? 'machine' : null) && saved
    }
    if (patch.layout !== undefined || patch.sort !== undefined) {
        saved = safeSetItem(LAYOUT_KEY, next.layout === DEFAULT_SESSION_LIST_VIEW.layout && next.sort !== 'codex'
            ? null
            : next.layout) && saved
    }
    if (patch.sort !== undefined) {
        saved = safeSetItem(SORT_KEY, next.sort === DEFAULT_SESSION_LIST_VIEW.sort && next.layout === 'recent' ? null : next.sort) && saved
    }
    if (patch.status !== undefined) {
        saved = safeSetItem(STATUS_KEY, next.status === DEFAULT_SESSION_LIST_VIEW.status ? null : next.status) && saved
        saved = safeSetItem(LEGACY_ACTIVE_ONLY_KEY, null) && saved
    }
    if (patch.activeFirst !== undefined) {
        saved = safeSetItem(ACTIVE_FIRST_KEY, next.activeFirst === (next.layout === 'projects') ? null : String(next.activeFirst)) && saved
    }
    if (patch.unreadOnly !== undefined) {
        saved = safeSetItem(UNREAD_ONLY_KEY, next.unreadOnly === DEFAULT_SESSION_LIST_VIEW.unreadOnly ? null : String(next.unreadOnly)) && saved
    }
    if (patch.showCodexWorktrees !== undefined) {
        saved = safeSetItem(SHOW_CODEX_WORKTREES_KEY, next.showCodexWorktrees ? 'true' : null) && saved
    }
    unsaved = saved ? null : next
    emit()
}

export function getShowCodexWorktrees(): boolean {
    return getSnapshot().showCodexWorktrees
}

// Badge and directory suggestions only need this preference, not every sort change.
export function useShowCodexWorktrees(): boolean {
    return useSyncExternalStore(subscribe, getShowCodexWorktrees, getShowCodexWorktrees)
}

export function isDefaultSessionListView(view: SessionListView, hasDesktop = false): boolean {
    const projectLayout = view.layout === 'projects'
    const defaultSort = projectLayout && hasDesktop ? 'codex' : DEFAULT_SESSION_LIST_VIEW.sort
    return view.sort === defaultSort
        && view.status === DEFAULT_SESSION_LIST_VIEW.status
        && (view.sort === 'codex' || view.activeFirst === projectLayout)
        && view.unreadOnly === DEFAULT_SESSION_LIST_VIEW.unreadOnly
        && view.showCodexWorktrees === DEFAULT_SESSION_LIST_VIEW.showCodexWorktrees
}

export function useSessionListView(): {
    view: SessionListView
    setView: (patch: Partial<SessionListView>) => void
} {
    const view = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    return { view, setView: updateSessionListView }
}
