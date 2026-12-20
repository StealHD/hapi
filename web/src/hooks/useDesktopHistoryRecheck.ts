import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { RPC_TARGET_MISSING_ERROR_CODE } from '@hapi/protocol/rpcMethods'
import { ApiError, type ApiClient } from '@/api/client'
import type { Session } from '@/types/api'
import { useOnlineStatus } from './useOnlineStatus'

// Route remounts can join a pending open. The Hub owns process retries and
// serializes different browsers. Never share a request across authenticated clients.
const opens = new WeakMap<ApiClient, Map<string, Promise<void>>>()

function openDesktop(api: ApiClient, sessionId: string, recheck: boolean): Promise<void> {
    const pending = opens.get(api) ?? new Map<string, Promise<void>>()
    const existing = pending.get(sessionId)
    if (existing) return existing
    opens.set(api, pending)
    const request = (recheck ? api.watchCodexDesktop(sessionId, { recheck: true }) : api.watchCodexDesktop(sessionId))
        .finally(() => pending.delete(sessionId))
    pending.set(sessionId, request)
    return request
}

export type DesktopHistoryStatus = 'connecting' | 'checking' | 'reconnecting' | 'readOnly' | 'runnerUnavailable' | 'failed' | null

export function useDesktopHistoryRecheck(
    api: ApiClient | null,
    sessionId: string,
    session: Session | null,
    refetchSession: () => Promise<unknown>,
    refetchMessages: () => Promise<void>,
    machineOnline?: boolean,
    disconnected = false,
    windowsProject = false,
) {
    const metadata = session?.metadata
    const desktop = metadata?.codexDesktop
    const diverged = Boolean(desktop && metadata?.conversationHistoryDiverged === true)
    const blocked = Boolean(desktop && metadata?.codexDesktopHistoryBlocked)
    // Unarchive edits metadata only. A detail refresh (including the SSE
    // echo) must not start a worker in the tab that has the archive open.
    // Explicit reconnect still works, and a fresh visit opens normally.
    const archived = Boolean(desktop && session?.id === sessionId && metadata?.lifecycleState === 'archived')
    const [archiveView, setArchiveView] = useState<{ api: ApiClient | null; sessionId: string } | null>(null)
    const held = archived || (archiveView?.sessionId === sessionId && archiveView.api === api && !session?.active)
    useEffect(() => {
        if (archived) setArchiveView({ api, sessionId })
        else if (!held) setArchiveView(null)
    }, [api, sessionId, archived, held])
    const eligible = Boolean(desktop && metadata?.flavor === 'codex' && session?.id === sessionId
        && !desktop.missing && (!desktop.projectIndex || windowsProject) && !metadata.codexDesktopHistoryBlocked && !metadata.codexRuntime
        && !held)
    const key = JSON.stringify([sessionId, metadata?.machineId, metadata?.codexSessionId, desktop?.home])
    // A Windows worker exits to release its writer between turns. Once this
    // exact chat has opened, keep its editor mounted while a new reader binds.
    const [openedProject, setOpenedProject] = useState<{ api: ApiClient; key: string } | null>(null)
    const keepProjectChat = Boolean(api && windowsProject && eligible && !diverged
        && (session?.active || (openedProject?.api === api && openedProject.key === key)))
    useEffect(() => {
        setOpenedProject(previous => {
            if (!api || !windowsProject || !eligible || diverged) return null
            if (previous?.key === key && previous.api === api) return previous
            return session?.active ? { api, key } : null
        })
    }, [api, windowsProject, eligible, diverged, key, session?.active])
    const [attempt, setAttempt] = useState<{ api: ApiClient | null; key: string; state: DesktopHistoryStatus } | null>(null)
    const current = !held && attempt?.key === key && attempt.api === api ? attempt : null
    const online = useOnlineStatus()
    const busy = current?.state === 'connecting' || current?.state === 'checking' || current?.state === 'reconnecting'
    const recovered = Boolean(session?.active && !diverged && !blocked)
    useEffect(() => {
        if (!current || (!busy && recovered)) setAttempt(null)
    }, [current, busy, recovered])

    // An SSE patch can clear the freeze before the original worker is ready.
    // Keep controls locked until the open and the detail refresh have settled.
    const opening = busy || (!current && eligible && (session?.active === false || Boolean(api && opens.get(api)?.has(sessionId))))
    let status: DesktopHistoryStatus = null
    if (opening) status = current?.state ?? (diverged ? 'checking' : 'connecting')
    else if (blocked || (diverged && !eligible)) status = 'readOnly'
    else if (eligible && !recovered) {
        status = current?.state ?? (diverged ? 'readOnly' : 'failed')
        if (status === 'readOnly' && !diverged) status = 'failed'
    }
    const retryable = eligible && (status === 'runnerUnavailable' || status === 'failed')
    const retry = useCallback(() => {
        if (retryable) setAttempt({ api, key, state: 'reconnecting' })
    }, [retryable, api, key])

    // Only a real recovery edge can trigger a retry. Focus changes, repeated
    // heartbeats, failed refreshes and ordinary watch ticks cannot start one.
    const previous = useRef({ key, online, machineOnline, disconnected })
    useEffect(() => {
        const before = previous.current
        previous.current = { key, online, machineOnline, disconnected }
        if (before.key === key && online && (
            (!before.online && !disconnected) || (before.disconnected && !disconnected)
            || (before.machineOnline === false && machineOnline === true)
        )) retry()
    }, [key, online, machineOnline, disconnected, retry])

    // A parked PWA can receive SSE changes while it is hidden. Select the
    // request body on becoming visible, without restarting a running check.
    const latest = useEffectEvent(() => ({ diverged, status, eligible }))
    const refresh = useEffectEvent((withMessages: boolean) =>
        Promise.all([refetchSession(), withMessages ? refetchMessages() : undefined]))
    useEffect(() => {
        if (!api || !opening) return
        let cancelled = false
        const open = async () => {
            if (document.hidden) return
            document.removeEventListener('visibilitychange', open)
            const { diverged, status, eligible } = latest()
            if (!eligible) {
                setAttempt(null)
                return
            }
            setAttempt({ api, key, state: status })
            let outcome: DesktopHistoryStatus = null
            try {
                await openDesktop(api, sessionId, diverged)
            } catch (error) {
                const code = error instanceof ApiError ? error.code : undefined
                outcome = code === RPC_TARGET_MISSING_ERROR_CODE ? 'runnerUnavailable'
                    : code === 'desktop_control_unavailable' && diverged ? 'readOnly' : 'failed'
            }
            if (cancelled) return
            try {
                // Even a failed open may have verified the history or lost
                // its reply after activation. Refresh once before deciding
                // whether the next attempt needs recheck or ordinary open.
                await refresh(!outcome)
            } catch {
                outcome ??= 'failed'
            }
            if (!cancelled) setAttempt({ api, key, state: outcome })
        }
        document.addEventListener('visibilitychange', open)
        void open()
        return () => {
            cancelled = true
            document.removeEventListener('visibilitychange', open)
        }
    }, [api, key, sessionId, opening])

    return { status, retry: retryable ? retry : undefined, opening, archiveView: held, keepProjectChat }
}
