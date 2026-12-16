import { ComposerPanelsProvider } from '@/components/AssistantChat/ComposerPanels'
import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiError, type ApiClient } from '@/api/client'
import type { DesktopAnswerRequest } from '@hapi/protocol/schemas'
import { isAsyncRequestUserInput } from './requestUserInput'
import type { AgentState, Session } from '@/types/api'
import { isDesktopQuestionGroup } from '@/lib/pendingRequests'
import { useTranslation } from '@/lib/use-translation'
import { Button } from '@/components/ui/button'

type DesktopMode = NonNullable<NonNullable<Session['metadata']>['codexDesktop']>['mode']
type Phase = 'checkRequired' | 'locked' | 'checking' | 'checkingFailed' | 'threadUnavailable'
    | 'requestInactive' | 'unconfirmed' | 'submitting' | 'submitted' | 'ready'
type DesktopAnswerPhase = NonNullable<NonNullable<AgentState['requests']>[string]['desktopAnswer']>
    | 'requestInactive' | 'submitted'
type AnswerBody = Omit<DesktopAnswerRequest, 'id'>
type Control = {
    desktopPhase: (id: string) => DesktopAnswerPhase | undefined
    desktopAction: (id: string, body?: AnswerBody, ids?: string[]) => Promise<boolean>
    locateQuestion?: (id: string) => void
    refresh: () => void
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

export function PermissionControlProvider({ api, sessionId, mode, active, enabled = true, compactQuestions = false, hostControlsModel = false, agentState, agentStateVersion = 0, onRefresh, onRequestInactive, onLocateQuestion, children }: {
    api: ApiClient
    sessionId: string
    mode: DesktopMode
    active: boolean
    enabled?: boolean
    compactQuestions?: boolean
    hostControlsModel?: boolean
    agentState?: AgentState | null
    agentStateVersion?: number
    onRefresh: () => void
    onRequestInactive?: (id: string) => void
    onLocateQuestion?: (id: string) => void
    children: ReactNode
}) {
    const [snapshot, setSnapshot] = useState<Snapshot>({ mode, active, revision: 0, requests: new Map() })
    const inFlight = useRef(new Set<string>())
    // A single native reply locks all its members until session state catches up.
    const [answers, setAnswers] = useState(() => new Map<string, { phase: DesktopAnswerPhase; version: number }>())
    const latestVersion = useRef(agentStateVersion)
    useLayoutEffect(() => { latestVersion.current = agentStateVersion }, [agentStateVersion])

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
                if (result === 'requestInactive') onRequestInactive?.(id)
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
                if (result === 'requestInactive') onRequestInactive?.(id)
                if (result === 'requestInactive' || result === 'locked') onRefresh()
                return false
            } finally {
                inFlight.current.delete(id)
            }
        }

        function desktopPhase(id: string): DesktopAnswerPhase | undefined {
            const request = agentState?.requests?.[id]
            if (!request || !isAsyncRequestUserInput(request.tool, request.arguments)) return
            const local = answers.get(id)
            if (!mode || !request.desktopAnswer) return local?.phase
            if (!active || agentState?.completedRequests?.[id]) return 'requestInactive'
            if (request.desktopAnswer !== 'ready') return request.desktopAnswer
            // A ready snapshot received before the response, or a refetch at
            // that version, cannot unlock the card. Only a newer snapshot can.
            if (local && local.version >= agentStateVersion) return local.phase
            return 'ready'
        }

        async function desktopAction(id: string, body?: AnswerBody, ids = [id]): Promise<boolean> {
            if (!active || ids.some(key => desktopPhase(key) !== 'ready' || inFlight.current.has(key))) return false
            const remember = (phase?: DesktopAnswerPhase, version = latestVersion.current) => setAnswers(current => {
                const next = new Map(current)
                for (const key of ids) {
                    if (phase) next.set(key, { phase, version })
                    else next.delete(key)
                }
                return next
            })
            for (const key of ids) inFlight.current.add(key)
            remember('sending', Infinity)
            try {
                if (!body) {
                    await api.denyPermission(sessionId, id)
                    remember('submitted')
                    return true
                }
                const { status } = await api.answerDesktopQuestion(sessionId, ids[0]!, body)
                // Only the completedRequests projection settles the card.
                remember(status === 'resolved' ? 'sending' : status)
            } catch (error) {
                const result = responsePhase(error)
                if (result === 'requestInactive') {
                    remember('requestInactive')
                    // A batch rejection does not identify which sibling expired.
                    // Refetch the authoritative set instead of hiding a valid question.
                    if (ids.length === 1) onRequestInactive?.(id)
                } else if (result === 'unconfirmed' || (error instanceof ApiError && error.status >= 500
                    && error.code !== 'rpc_target_missing')) remember('unconfirmed')
                else {
                    remember()
                    onRefresh()
                    throw error
                }
            } finally {
                for (const key of ids) inFlight.current.delete(key)
            }
            onRefresh()
            return false
        }

        return { phase, check, submit, desktopPhase, desktopAction, refresh: onRefresh, locateQuestion: onLocateQuestion }
    }, [active, agentState, agentStateVersion, answers, api, mode, onLocateQuestion, onRefresh, onRequestInactive, sessionId, snapshot])

    const pending = Object.values(agentState?.requests ?? {})
    const single = pending.length === 1 ? pending[0] : undefined
    // An async question can still be opened and closed while the desktop
    // cannot accept replies. The action itself stays gated by desktopPhase.
    const compact = Boolean(compactQuestions && active && enabled && mode && (
        single ? isAsyncRequestUserInput(single.tool, single.arguments) : isDesktopQuestionGroup(pending)
    ))
    return <PermissionControlContext.Provider value={enabled ? control : null}>
        <ComposerPanelsProvider compact={compact} hostControlsModel={hostControlsModel}>
            {children}
        </ComposerPanelsProvider>
    </PermissionControlContext.Provider>
}

export function useQuestionLocator() {
    return useContext(PermissionControlContext)?.locateQuestion
}

export function useDesktopAnswerLabel() {
    const provider = useContext(PermissionControlContext)
    const { t } = useTranslation()
    return (id: string) => {
        const phase = provider?.desktopPhase(id)
        return phase === 'sending' || phase === 'queued' || phase === 'unconfirmed'
            ? t(`tool.desktopAnswer.${phase}`) : null
    }
}

export function usePermissionControl(requestId: string | undefined, disabled: boolean, asyncInput = false) {
    const provider = useContext(PermissionControlContext)
    const desktop = asyncInput && requestId && provider ? provider.desktopPhase(requestId) : undefined
    if (desktop && requestId && provider) {
        return {
            phase: desktop,
            blocked: disabled || desktop !== 'ready',
            check: desktop === 'unconfirmed' && !disabled ? provider.refresh : undefined,
            desktopAction: (body?: AnswerBody, ids?: string[]) => provider.desktopAction(requestId, body, ids)
        }
    }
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
