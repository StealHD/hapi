import { useEffect, useState } from 'react'
import { RPC_TARGET_MISSING_ERROR_CODE } from '@hapi/protocol/rpcMethods'
import { ApiError, type ApiClient } from '@/api/client'
import type { Session } from '@/types/api'

// A chat can remount while the same Hub is still validating its history.
// Never share the request across authenticated clients.
const checks = new WeakMap<ApiClient, Map<string, Promise<void>>>()

function recheck(api: ApiClient, sessionId: string): Promise<void> {
    const pending = checks.get(api) ?? new Map<string, Promise<void>>()
    const existing = pending.get(sessionId)
    if (existing) return existing
    checks.set(api, pending)
    const request = api.watchCodexDesktop(sessionId, { recheck: true })
        .finally(() => pending.delete(sessionId))
    pending.set(sessionId, request)
    return request
}

export type DesktopHistoryStatus = 'checking' | 'readOnly' | 'runnerUnavailable' | null

export function useDesktopHistoryRecheck(
    api: ApiClient | null,
    sessionId: string,
    session: Session | null,
    refetchSession: () => Promise<unknown>,
    refetchMessages: () => Promise<void>,
): DesktopHistoryStatus {
    const metadata = session?.metadata
    const desktop = metadata?.codexDesktop
    const diverged = Boolean(desktop && metadata?.conversationHistoryDiverged === true)
    const eligible = diverged && metadata?.flavor === 'codex' && session?.id === sessionId && session.active === false
        && !desktop?.missing && !desktop?.projectIndex && !metadata.codexDesktopHistoryBlocked && !metadata.codexRuntime
        && metadata.lifecycleState !== 'archived'
    const [attempt, setAttempt] = useState<{ id: string; state: DesktopHistoryStatus } | null>(null)
    const current = attempt?.id === sessionId ? attempt : null
    useEffect(() => { setAttempt(null) }, [api, sessionId])

    // The Hub can clear the divergence flag via SSE before the worker is ready.
    // Hold off normal watch and writes until open and the refresh have settled.
    const checking = current ? current.state === 'checking' : eligible || Boolean(api && checks.get(api)?.has(sessionId))
    useEffect(() => {
        if (!api || !checking) return
        let cancelled = false
        const open = async () => {
            if (document.hidden) return
            document.removeEventListener('visibilitychange', open)
            setAttempt({ id: sessionId, state: 'checking' })
            try {
                await recheck(api, sessionId)
                if (cancelled) return
                await Promise.all([refetchSession(), refetchMessages()])
                if (!cancelled) setAttempt({ id: sessionId, state: null })
            } catch (error) {
                // Keep the cached transcript readable. Re-entering the chat
                // can try again, but watch ticks and visibility changes cannot.
                const unavailable = error instanceof ApiError && error.code === RPC_TARGET_MISSING_ERROR_CODE
                if (!cancelled) setAttempt({ id: sessionId, state: unavailable ? 'runnerUnavailable' : 'readOnly' })
            }
        }
        document.addEventListener('visibilitychange', open)
        void open()
        return () => {
            cancelled = true
            document.removeEventListener('visibilitychange', open)
        }
    }, [api, sessionId, checking, refetchSession, refetchMessages])

    if (checking) return 'checking'
    if (current?.state && !session?.active) return current.state
    return diverged ? 'readOnly' : null
}
