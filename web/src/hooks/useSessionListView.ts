import { accountKey, accountStorage } from '@/lib/accountStorage'
import { useCallback, useSyncExternalStore } from 'react'

/**
 * The session list and menu share sort and filter preferences across tabs.
 */
export type SessionListSort = 'last-message' | 'created' | 'codex'
export type SessionListStatus = 'all' | 'active' | 'archived'

export type SessionListView = {
    sort: SessionListSort
    status: SessionListStatus
    activeFirst: boolean
    unreadOnly: boolean
    showCodexWorktrees: boolean
}

export const DEFAULT_SESSION_LIST_VIEW: SessionListView = {
    sort: 'last-message',
    status: 'all',
    activeFirst: true,
    unreadOnly: false,
    showCodexWorktrees: false
}

const SORT_KEY = 'hapi-session-list-sort'
const STATUS_KEY = 'hapi-session-list-status'
const ACTIVE_FIRST_KEY = 'hapi-session-list-active-first'
const UNREAD_ONLY_KEY = 'hapi-session-list-unread-only'
const SHOW_CODEX_WORKTREES_KEY = 'hapi-session-list-show-codex-worktrees'
// Pre-status "Show active sessions only" setting; read once as the default status.
const LEGACY_ACTIVE_ONLY_KEY = 'hapi-show-active-sessions-only'
const VIEW_KEYS = [SORT_KEY, STATUS_KEY, ACTIVE_FIRST_KEY, UNREAD_ONLY_KEY, SHOW_CODEX_WORKTREES_KEY, LEGACY_ACTIVE_ONLY_KEY]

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

export function effectiveSessionListView(view: SessionListView, hasDesktop: boolean): SessionListView {
    if (view.sort === 'codex' || (hasDesktop && !safeGetItem(SORT_KEY) && !unsaved)) {
        return { ...view, sort: 'codex', activeFirst: false }
    }
    return view
}

export function readSessionListView(): SessionListView {
    const sort = safeGetItem(SORT_KEY)
    const status = safeGetItem(STATUS_KEY)
    const activeFirst = safeGetItem(ACTIVE_FIRST_KEY)
    const unreadOnly = safeGetItem(UNREAD_ONLY_KEY)
    return {
        sort: SORTS.includes(sort as SessionListSort) ? sort as SessionListSort : DEFAULT_SESSION_LIST_VIEW.sort,
        status: STATUSES.includes(status as SessionListStatus)
            ? status as SessionListStatus
            : safeGetItem(LEGACY_ACTIVE_ONLY_KEY) === 'true' ? 'active' : DEFAULT_SESSION_LIST_VIEW.status,
        activeFirst: activeFirst === null ? DEFAULT_SESSION_LIST_VIEW.activeFirst : activeFirst === 'true',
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

export function updateSessionListView(patch: Partial<SessionListView>, hasDesktop = false): void {
    const previous = getSnapshot()
    const next = { ...previous, ...patch }
    // Defaults are stored as absent keys, like the other display preferences.
    let saved = true
    if (patch.sort !== undefined) {
        saved = safeSetItem(SORT_KEY, next.sort === DEFAULT_SESSION_LIST_VIEW.sort && !hasDesktop ? null : next.sort) && saved
    }
    if (patch.status !== undefined) {
        saved = safeSetItem(STATUS_KEY, next.status === DEFAULT_SESSION_LIST_VIEW.status ? null : next.status) && saved
        saved = safeSetItem(LEGACY_ACTIVE_ONLY_KEY, null) && saved
    }
    if (patch.activeFirst !== undefined) {
        saved = safeSetItem(ACTIVE_FIRST_KEY, next.activeFirst === DEFAULT_SESSION_LIST_VIEW.activeFirst ? null : String(next.activeFirst)) && saved
    }
    if (patch.unreadOnly !== undefined) {
        saved = safeSetItem(UNREAD_ONLY_KEY, next.unreadOnly === DEFAULT_SESSION_LIST_VIEW.unreadOnly ? null : String(next.unreadOnly)) && saved
    }
    if (patch.showCodexWorktrees !== undefined) {
        saved = safeSetItem(SHOW_CODEX_WORKTREES_KEY, next.showCodexWorktrees ? 'true' : null) && saved
    }
    // An in-memory filter change must preserve the implicit desktop sort.
    if (!saved && patch.sort === undefined) next.sort = effectiveSessionListView(previous, hasDesktop).sort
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
    return view.sort === (hasDesktop ? 'codex' : DEFAULT_SESSION_LIST_VIEW.sort)
        && view.status === DEFAULT_SESSION_LIST_VIEW.status
        && (hasDesktop || view.activeFirst === DEFAULT_SESSION_LIST_VIEW.activeFirst)
        && view.unreadOnly === DEFAULT_SESSION_LIST_VIEW.unreadOnly
        && view.showCodexWorktrees === DEFAULT_SESSION_LIST_VIEW.showCodexWorktrees
}

export function useSessionListView(hasDesktop = false): {
    view: SessionListView
    setView: (patch: Partial<SessionListView>) => void
} {
    const view = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    const setView = useCallback((patch: Partial<SessionListView>) => updateSessionListView(patch, hasDesktop), [hasDesktop])
    return { view, setView }
}
