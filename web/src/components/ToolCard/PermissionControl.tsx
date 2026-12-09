import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError, type ApiClient } from '@/api/client'
import type { Session } from '@/types/api'
import { useTranslation } from '@/lib/use-translation'
import { Button } from '@/components/ui/button'

type DesktopMode = NonNullable<NonNullable<Session['metadata']>['codexDesktop']>['mode']
type Phase = 'checkRequired' | 'locked' | 'checking' | 'checkingFailed' | 'threadUnavailable'
    | 'requestInactive' | 'unconfirmed' | 'submitting' | 'submitted' | 'ready'
type Control = {
    phase: (id: string) => Phase
    check: (id: string) => Promise<void>
    submit: (id: string, action: () => Promise<void>) => Promise<boolean>
}
type RequestFeedback = { phase: Phase; revision: number }
type Snapshot = {
    mode: DesktopMode
    active: boolean
    revision: number
    lockRevision?: number
    requests: ReadonlyMap<string, RequestFeedback>
}

const PermissionControlContext = createContext<Control | null>(null)

function responsePhase(error: unknown): Phase | undefined {
    if (error instanceof TypeError || error instanceof SyntaxError
        || (error instanceof DOMException && error.name === 'AbortError')) return 'unconfirmed'
    if (!(error instanceof ApiError)) return undefined
    switch (error.code) {
        case 'desktop_control_unavailable': return 'locked'
        case 'permission_control_check_required': return 'checkRequired'
        case 'permission_thread_unavailable':
        case 'rpc_target_missing':
        case 'session_inactive': return 'threadUnavailable'
        case 'permission_request_inactive': return 'requestInactive'
        case 'operation_unconfirmed': return 'unconfirmed'
        default: return !error.code && error.status >= 500 ? 'unconfirmed' : undefined
    }
}

export function PermissionControlProvider({ api, sessionId, mode, active, enabled = true, onRefresh, children }: {
    api: ApiClient
    sessionId: string
    mode: DesktopMode
    active: boolean
    enabled?: boolean
    onRefresh: () => void
    children: ReactNode
}) {
    const [snapshot, setSnapshot] = useState<Snapshot>({ mode, active, revision: 0, requests: new Map() })
    const inFlight = useRef(new Set<string>())

    // Scope provisional permission to the desktop binding that answered the check.
    // A later ownership transition from SSE must supersede it.
    if (snapshot.mode !== mode || snapshot.active !== active) {
        setSnapshot({ ...snapshot, mode, active, revision: snapshot.revision + 1 })
    }

    const control = useMemo<Control>(() => {
        function phase(id: string): Phase {
            const result = snapshot.requests.get(id)
            if (result && result.phase !== 'ready' && result.phase !== 'locked' && result.phase !== 'checkRequired') {
                return result.phase
            }
            if (snapshot.lockRevision === snapshot.revision) return 'locked'
            if (result?.revision === snapshot.revision) return result.phase
            if (mode === 'queue') return 'locked'
            return mode === 'view' ? 'checkRequired' : 'ready'
        }

        function update(id: string, next: Phase | undefined, checked = false) {
            setSnapshot(current => {
                const requests = new Map(current.requests)
                if (next === 'locked' && current.revision === snapshot.revision) {
                    // A verified lock also invalidates successful checks for other requests.
                    const revision = current.revision + 1
                    requests.set(id, { phase: next, revision })
                    return { ...current, requests, revision, lockRevision: revision }
                }
                if (next) requests.set(id, { phase: next, revision: snapshot.revision })
                else requests.delete(id)
                const lockRevision = checked && current.revision === snapshot.revision ? undefined : current.lockRevision
                return { ...current, requests, lockRevision }
            })
        }

        async function check(id: string) {
            if (!active || inFlight.current.has(id)) return
            inFlight.current.add(id)
            update(id, 'checking')
            try {
                await api.checkPermissionControl(sessionId, id)
                update(id, 'ready', true)
                onRefresh()
            } catch (error) {
                const phase = responsePhase(error)
                const hadUnconfirmedAnswer = snapshot.requests.get(id)?.phase === 'unconfirmed'
                const result = phase === 'unconfirmed' && !hadUnconfirmedAnswer ? 'checkingFailed' : phase ?? 'checkingFailed'
                update(id, result)
                if (result === 'requestInactive' || result === 'locked') onRefresh()
            } finally {
                inFlight.current.delete(id)
            }
        }

        async function submit(id: string, action: () => Promise<void>): Promise<boolean> {
            if (!active || phase(id) !== 'ready' || inFlight.current.has(id)) return false
            inFlight.current.add(id)
            const prior = snapshot.requests.get(id)
            update(id, 'submitting')
            try {
                await action()
                update(id, 'submitted')
                return true
            } catch (error) {
                const result = responsePhase(error)
                update(id, result ?? prior?.phase)
                if (!result) throw error
                if (result === 'requestInactive' || result === 'locked') onRefresh()
                return false
            } finally {
                inFlight.current.delete(id)
            }
        }
        return { phase, check, submit }
    }, [active, api, mode, onRefresh, sessionId, snapshot])

    return <PermissionControlContext.Provider value={enabled ? control : null}>
        {children}
    </PermissionControlContext.Provider>
}

export function usePermissionControl(requestId: string | undefined, disabled: boolean) {
    const provider = useContext(PermissionControlContext)
    const phase = requestId && provider ? provider.phase(requestId) : 'ready'
    return {
        phase,
        blocked: disabled || phase !== 'ready',
        check: requestId && provider && !disabled ? () => provider.check(requestId) : undefined,
        submit: requestId && provider ? (action: () => Promise<void>) => provider.submit(requestId, action) : undefined
    }
}

export function PermissionControlNotice({ phase, check }: Pick<ReturnType<typeof usePermissionControl>, 'phase' | 'check'>) {
    const { t } = useTranslation()
    if (phase === 'ready' || phase === 'submitting') return null

    const message = phase === 'checkRequired' ? null : t(`tool.permissionControl.${phase}`)
    const checking = phase === 'checking'
    const showCheck = check && phase !== 'submitted' && phase !== 'requestInactive'
    return (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[var(--app-hint)]" role="status">
            {message && <span>{message}</span>}
            {showCheck && (
                <Button
                    className="min-h-11"
                    disabled={checking}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void check()}
                >
                    {t(phase === 'checkRequired' ? 'tool.permissionControl.check' : 'tool.permissionControl.recheck')}
                </Button>
            )}
        </div>
    )
}
