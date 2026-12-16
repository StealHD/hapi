import { ComposerGlass, useChatGlass } from '@/components/ui/ChatGlassSurface'
import { useQuestionPanel } from './ComposerPanels'
import { ControlButton } from '@/components/ui/glass-controls'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ApiClient } from '@/api/client'
import type { AgentState } from '@/types/api'
import type { ChatToolCall } from '@/chat/types'
import { useDesktopAnswerLabel } from '@/components/ToolCard/PermissionControl'
import { RequestUserInputFooter } from '@/components/ToolCard/RequestUserInputFooter'
import { isAsyncRequestUserInput, parseRequestUserInputInput } from '@/components/ToolCard/requestUserInput'
import { useTranslation } from '@/lib/use-translation'

type Entry = [string, NonNullable<AgentState['requests']>[string]]

// Only Runner-advertised root requests have a turn id. A legacy request or
// another tool keeps its own independent answer path.
function groupRequests(requests: Entry[]) {
    const groups = new Map<string, Entry[]>()
    const readyTurns = new Set(requests.filter(([, r]) => r.desktopAnswer === 'ready').map(([, r]) => r.desktopQuestionTurnId))
    for (const entry of requests) {
        const [id, request] = entry
        const turnId = request.desktopAnswer && request.desktopQuestionTurnId
        // A new question can arrive after its siblings have already queued.
        // Never include their locked drafts in another delivery.
        const locked = turnId && request.desktopAnswer !== 'ready' && readyTurns.has(turnId)
        const key = turnId ? `${locked ? 'locked' : 'turn'}:${turnId}` : `request:${id}`
        const group = groups.get(key)
        if (group) group.push(entry)
        else groups.set(key, [entry])
    }
    return Array.from(groups)
}

/** Read live requests, not the paginated transcript: old questions remain reachable. */
export function AsyncQuestionsPanel(props: {
    api: ApiClient
    sessionId: string
    requests: AgentState['requests']
    disabled: boolean
    onRefresh: () => void
    targetRequestId?: string
    targetVersion?: number
    toggleTarget?: boolean
    onTargetConsumed?: () => void
}) {
    const { t } = useTranslation()
    const answerLabel = useDesktopAnswerLabel()
    const glass = useChatGlass()
    const content = useRef<HTMLDivElement>(null)
    const { expanded, setExpanded, id: contentId, hasStatusToggle, closing: leaving } = useQuestionPanel()
    const [highlightedRequestId, setHighlightedRequestId] = useState<string | null>(null)
    const requestRefs = useRef(new Map<string, HTMLElement>())
    const highlightTimerRef = useRef<number | null>(null)
    const requests = Object.entries(props.requests ?? {})
        .filter(([, request]) => isAsyncRequestUserInput(request.tool, request.arguments))
        // Equal timestamps are common for native batches. Keep their source order.
        .sort(([, a], [, b]) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    const requestIds = requests.map(([id]) => id).join('\u0000')
    const hasRequests = requests.length > 0
    const popup = hasStatusToggle && glass
    const closing = popup && leaving === 'questions'

    useLayoutEffect(() => {
        if (!hasRequests && expanded) setExpanded(false)
    }, [hasRequests, expanded, setExpanded])

    useEffect(() => () => {
        if (highlightTimerRef.current !== null) {
            window.clearTimeout(highlightTimerRef.current)
        }
    }, [])

    useEffect(() => {
        const targetRequestId = props.targetRequestId
        if (!targetRequestId || !requests.some(([id]) => id === targetRequestId)) return
        // A route or menu selection always locates its question. Only the
        // single status button toggles a question that is already visible.
        const current = requestRefs.current.get(targetRequestId)
        if (props.toggleTarget && expanded && current && (!(current instanceof HTMLDetailsElement) || current.open)) {
            setExpanded(false)
            setHighlightedRequestId(null)
            props.onTargetConsumed?.()
            return
        }
        setExpanded(true)
        setHighlightedRequestId(targetRequestId)
        const openTimer = window.setTimeout(() => {
            const target = requestRefs.current.get(targetRequestId)
            if (!target) return
            if (target instanceof HTMLDetailsElement) target.open = true
            if (!popup) target.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
            target.focus({ preventScroll: true })
            props.onTargetConsumed?.()
        }, 0)
        if (highlightTimerRef.current !== null) {
            window.clearTimeout(highlightTimerRef.current)
        }
        highlightTimerRef.current = window.setTimeout(() => {
            setHighlightedRequestId(null)
            highlightTimerRef.current = null
        }, 1_800)
        return () => {
            window.clearTimeout(openTimer)
        }
    }, [props.onTargetConsumed, props.targetRequestId, props.targetVersion, props.toggleTarget, requestIds])

    if (requests.length === 0) return null
    const groups = groupRequests(requests)
    const singleLabel = groups.length === 1 ? answerLabel(requests[0]![0]) : null

    return (
        <section
            hidden={hasStatusToggle && !expanded && !closing}
            inert={closing}
            aria-hidden={closing || undefined}
            className={popup ? 'chat-question-popover relative mx-auto w-full max-w-content rounded-[24px]'
                : 'glass-panel mx-auto mb-2 w-full max-w-content rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)]'}
            data-composer-panel={popup ? 'questions' : undefined}
            data-glass-skip={glass ? '' : undefined}
            data-open={popup && expanded ? '' : undefined}
            aria-label={t('chat.asyncQuestions.title')}
        >
            {glass && <ComposerGlass />}
            {!hasStatusToggle ? (
                <ControlButton
                    type="button"
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                    aria-expanded={expanded}
                    aria-controls={contentId}
                    onClick={() => setExpanded((value) => !value)}
                >
                    <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                    <span className="min-w-0 flex-1 font-medium">{singleLabel ?? t('chat.asyncQuestions.title')}</span>
                    <span className="rounded-full bg-[var(--app-subtle-bg)] px-2 text-xs tabular-nums">{requests.length}</span>
                </ControlButton>
            ) : null}
            {/* Keep forms mounted so collapsing never discards a draft. */}
            <div
                ref={content}
                id={contentId}
                hidden={!expanded && !closing}
                className={hasStatusToggle ? undefined : 'max-h-[42dvh] overflow-y-auto overscroll-contain px-3 pb-3'}
            >
                {requests.every(([, request]) => !request.desktopAnswer) ? (
                    <p className="text-xs text-[var(--app-hint)]">{t('chat.asyncQuestions.hint')}</p>
                ) : null}
                {groups.map(([key, group]) => {
                    const [id, request] = group[0]!
                    const ids = group.map(([id]) => id)
                    const status = groups.length > 1 ? answerLabel(id) : null
                    const tool: ChatToolCall = {
                        id: key,
                        name: request.tool,
                        input: group.length === 1 ? request.arguments : {
                            isBlocking: false,
                            questions: group.flatMap(([, r]) => parseRequestUserInputInput(r.arguments).questions)
                        },
                        state: 'pending',
                        createdAt: request.createdAt ?? 0,
                        startedAt: null,
                        completedAt: null,
                        execStartedAt: null,
                        execCompletedAt: null,
                        description: null,
                        // Replies must use the request key, not the correlated toolCallId.
                        permission: { id, status: 'pending' }
                    }
                    if (request.desktopAnswer || (hasStatusToggle && requests.length === 1)) {
                        return (
                            <div
                                key={`${props.sessionId}:${key}`}
                                tabIndex={-1}
                                ref={(element) => {
                                    for (const key of ids) {
                                        if (element) requestRefs.current.set(key, element)
                                        else requestRefs.current.delete(key)
                                    }
                                }}
                                className={hasStatusToggle ? 'min-w-0 break-words rounded-[24px] p-3 outline-none' : 'min-w-0 break-words outline-none'}
                            >
                                <RequestUserInputFooter
                                    api={props.api}
                                    sessionId={props.sessionId}
                                    tool={tool}
                                    disabled={props.disabled}
                                    onDone={props.onRefresh}
                                    desktopGroup={request.desktopAnswer ? {
                                        requestIds: ids,
                                        glass: Boolean(glass),
                                        turnId: request.desktopQuestionTurnId,
                                        // Toggling the whole group must preserve the current step.
                                        targetRequestId: props.toggleTarget ? undefined : props.targetRequestId,
                                        targetVersion: props.targetVersion
                                    } : undefined}
                                />
                            </div>
                        )
                    }
                    return (
                        <details
                            key={`${props.sessionId}:${id}`}
                            ref={(element) => {
                                if (element) requestRefs.current.set(id, element)
                                else requestRefs.current.delete(id)
                            }}
                            data-pending-request-id={id}
                            tabIndex={-1}
                            className={`mt-2 rounded-lg border p-2 outline-none transition-shadow ${highlightedRequestId === id
                                ? 'border-[#FF9500] ring-2 ring-[#FF9500]/40'
                                : 'border-[var(--app-border)]'}`}
                        >
                            <summary className="glass-row cursor-pointer break-words text-sm font-medium">
                                {parseRequestUserInputInput(request.arguments).questions.map((question) => question.question).filter(Boolean).join(' · ') || t('tool.question')}
                                {status ? <span className="ml-2 text-xs text-[var(--app-hint)]">{status}</span> : null}
                            </summary>
                            <RequestUserInputFooter
                                api={props.api}
                                sessionId={props.sessionId}
                                tool={tool}
                                disabled={props.disabled}
                                onDone={props.onRefresh}
                            />
                        </details>
                    )
                })}
            </div>
        </section>
    )
}
