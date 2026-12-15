import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { SessionOutlineItem, SessionOutlineQuery } from '@hapi/protocol/apiTypes'
import type { ApiClient } from '@/api/client'
import { mergeOutlinePages } from '@/chat/outline'
import { formatMessageTimestampTitle, formatOutlineTimestamp } from '@/chat/presentation'
import { CloseIcon } from '@/components/icons'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { ControlButton, ControlInput } from '@/components/ui/glass-controls'
import { getMessageWindowState, subscribeMessageWindow } from '@/lib/message-window-store'
import { useTranslation } from '@/lib/use-translation'

export function ConversationOutlinePanel(props: {
    api: ApiClient
    sessionId: string
    lastUserMessageAt?: number
    onSelect: (item: SessionOutlineItem, signal: AbortSignal) => Promise<boolean>
    onClose: () => void
}) {
    const { t, locale } = useTranslation()
    const [searchQuery, setSearchQuery] = useState('')
    const [query, setQuery] = useState('')
    const normalizedSearchQuery = searchQuery.trim()
    useEffect(() => {
        const timer = window.setTimeout(() => setQuery(normalizedSearchQuery), normalizedSearchQuery ? 220 : 0)
        return () => window.clearTimeout(timer)
    }, [normalizedSearchQuery])

    // Only the epoch is shared with the body. Replacing or trimming its
    // message window must never replace the outline's pages or cursors.
    const epoch = useSyncExternalStore(
        useCallback(listener => subscribeMessageWindow(props.sessionId, listener), [props.sessionId]),
        () => getMessageWindowState(props.sessionId).epoch
    )
    const outline = useInfiniteQuery({
        queryKey: ['session-outline', props.sessionId, epoch, query],
        initialPageParam: { limit: 60, q: query } as SessionOutlineQuery,
        queryFn: ({ pageParam, signal }) => props.api.getSessionOutline(props.sessionId, pageParam, signal),
        getNextPageParam: ({ page }) => {
            if (!page.hasMore || page.nextBeforeAt === null || page.nextBeforeSeq === null) return undefined
            return { limit: 60, q: query, beforeAt: page.nextBeforeAt, beforeSeq: page.nextBeforeSeq, epoch: page.epoch }
        },
        retry: false,
        gcTime: 0,
        refetchOnWindowFocus: false
    })
    const { refetch } = outline
    const previousInput = useRef(props.lastUserMessageAt)
    useEffect(() => {
        if (previousInput.current !== props.lastUserMessageAt) {
            previousInput.current = props.lastUserMessageAt
            void refetch()
        }
    }, [props.lastUserMessageAt, refetch])

    const waiting = normalizedSearchQuery !== query || outline.isPending
    const items = useMemo(() => mergeOutlinePages(outline.data?.pages ?? []), [outline.data])
    const list = useRef<HTMLDivElement>(null)
    const previousPage = useRef<{ epoch: number; first?: string; query: string } | null>(null)
    useLayoutEffect(() => {
        const element = list.current
        const currentEpoch = outline.data?.pages.at(-1)?.page.epoch
        if (!element || currentEpoch === undefined || waiting) return
        const previous = previousPage.current
        if (!previous || previous.epoch !== currentEpoch || previous.query !== query) {
            element.scrollTop = element.scrollHeight
        } else if (previous.first && previous.first !== items[0]?.messageId) {
            // Show the newly loaded page just above the previous first row.
            const boundary = Array.from(element.querySelectorAll<HTMLElement>('[data-outline-id]'))
                .find(row => row.dataset.outlineId === previous.first)
            if (boundary) element.scrollTop = Math.max(0, boundary.offsetTop - element.clientHeight + boundary.offsetHeight)
        }
        previousPage.current = { epoch: currentEpoch, query, first: items[0]?.messageId }
    }, [items, outline.data, query, waiting])

    const jump = useRef<AbortController | null>(null)
    const [locating, setLocating] = useState(false)
    const [failedTarget, setFailedTarget] = useState<SessionOutlineItem | null>(null)
    useLayoutEffect(() => () => jump.current?.abort(), [])
    const select = async (item: SessionOutlineItem) => {
        if (jump.current) return
        const controller = new AbortController()
        jump.current = controller
        setLocating(true)
        setFailedTarget(null)
        const found = await props.onSelect(item, controller.signal).catch(() => false)
        if (controller.signal.aborted) return
        jump.current = null
        setLocating(false)
        if (found) props.onClose()
        else setFailedTarget(item)
    }
    const loadOlder = () => { void outline.fetchNextPage({ cancelRefetch: false }) }

    return (
        <aside
            data-conversation-outline=""
            className="glass-panel absolute inset-y-0 right-0 z-30 flex w-full max-w-[24rem] flex-col bg-[var(--app-bg)] shadow-2xl sm:w-[24rem]"
            aria-label={t('session.outline.title')}
        >
            <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 -left-px w-px bg-[var(--app-border)]" />
            <div data-outline-toolbar="" className="border-b border-[var(--app-border)] p-3">
                <div className="flex items-center gap-2">
                    <div className="relative min-w-0 flex-1">
                        <svg
                            xmlns="http://www.w3.org/2000/svg"
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--app-hint)]"
                            aria-hidden="true"
                        >
                            <circle cx="11" cy="11" r="8" />
                            <path d="m21 21-4.3-4.3" />
                        </svg>
                        <ControlInput
                            type="search"
                            value={searchQuery}
                            maxLength={512}
                            disabled={locating}
                            onChange={(event) => {
                                setFailedTarget(null)
                                setSearchQuery(event.target.value)
                            }}
                            placeholder={t('session.outline.searchPlaceholder')}
                            aria-label={t('session.outline.searchLabel')}
                            className="h-9 w-full rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] py-2 pl-9 pr-3 text-sm text-[var(--app-fg)] outline-none placeholder:text-[var(--app-hint)] focus:border-[var(--app-link)] focus:ring-1 focus:ring-[var(--app-link)]"
                        />
                    </div>
                    {!waiting && outline.hasNextPage ? (
                        <Button
                            variant="outline"
                            onClick={loadOlder}
                            disabled={outline.isFetching || locating}
                            aria-busy={outline.isFetching}
                            aria-label={outline.isFetching ? t('misc.loading') : t('session.outline.loadOlder')}
                            title={outline.isFetching ? t('misc.loading') : t('session.outline.loadOlder')}
                            className="h-9 w-9 shrink-0 px-0"
                        >
                            {outline.isFetching ? (
                                <Spinner size="sm" label={null} className="text-current" />
                            ) : (
                                <span className="text-base leading-none" aria-hidden="true">↑</span>
                            )}
                        </Button>
                    ) : null}
                    <Button
                        variant="outline"
                        type="button"
                        onClick={props.onClose}
                        aria-label={t('button.close')}
                        title={t('button.close')}
                        className="h-9 w-9 shrink-0 rounded-md px-0"
                    >
                        <CloseIcon className="h-4 w-4" />
                    </Button>
                </div>
                {query && !waiting && items.length > 0 ? (
                    <div className="mt-1.5 text-right text-xs text-[var(--app-hint)]" aria-live="polite">
                        {t('session.outline.matches', { count: String(items.length) + (outline.hasNextPage ? '+' : '') })}
                    </div>
                ) : null}
                {locating ? <div role="status" className="mt-2 text-sm">{t('misc.loading')}</div> : null}
                {(outline.isError && !waiting) || failedTarget ? (
                    <div role="alert" className="mt-2 flex items-center justify-between gap-2 text-sm">
                        {t(failedTarget ? 'session.outline.jumpFailed' : 'session.outline.loadFailed')}
                        <Button variant="outline" type="button" onClick={() => {
                            if (failedTarget) void select(failedTarget)
                            else if (outline.isFetchNextPageError) loadOlder()
                            else void refetch()
                        }}>{t('button.retry')}</Button>
                    </div>
                ) : null}
            </div>

            <div ref={list} className="app-scroll-y relative min-h-0 flex-1 p-2">
                {waiting ? (
                    <Spinner size="sm" label={t('misc.loading')} className="my-8" />
                ) : items.length === 0 ? (
                    outline.isError ? null : (
                        <div className="px-2 py-8 text-center text-sm text-[var(--app-hint)]">
                            {t(query ? 'session.outline.noSearchResults' : 'session.outline.noPrompts')}
                        </div>
                    )
                ) : (
                    <div className="space-y-1">
                        {items.map((item) => {
                            const createdAt = new Date(item.invokedAt ?? item.createdAt)
                            return (
                                <ControlButton
                                    key={item.messageId}
                                    data-outline-id={item.messageId}
                                    type="button"
                                    disabled={locating}
                                    onClick={() => void select(item)}
                                    className="group block w-full min-w-0 rounded-md px-2 py-2 text-left transition-colors hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]"
                                >
                                    <span className="flex min-w-0 items-center gap-2 text-[11px] font-medium tabular-nums text-[var(--app-hint)]">
                                        <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--app-button)]" aria-hidden="true" />
                                        <time
                                            dateTime={createdAt.toISOString()}
                                            title={formatMessageTimestampTitle(createdAt)}
                                            className="truncate"
                                        >
                                            {formatOutlineTimestamp(createdAt, locale)}
                                        </time>
                                    </span>
                                    <span className="mt-0.5 line-clamp-2 pl-4 text-sm leading-snug text-[var(--app-fg)]">
                                        {item.label}
                                    </span>
                                </ControlButton>
                            )
                        })}
                    </div>
                )}
            </div>
        </aside>
    )
}
