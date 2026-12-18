import { ControlButton } from '@/components/ui/glass-controls'
import { useInfiniteQuery } from '@tanstack/react-query'
import type { ApiClient } from '@/api/client'
import type { Session } from '@/types/api'
import { useTranslation } from '@/lib/use-translation'
import type { DesktopHistoryStatus } from '@/hooks/useDesktopHistoryRecheck'

export function CodexProjectHistory({ api, session, online, onBack, onNew, windowsStatus, onRetry }: {
    api: ApiClient | null; session: Session; online: boolean; onBack: () => void; onNew?: () => void
    windowsStatus?: DesktopHistoryStatus | 'history'; onRetry?: () => void
}) {
    const { t } = useTranslation()
    const desktop = session.metadata!.codexDesktop!
    const query = useInfiniteQuery({
        queryKey: ['project-history', session.id, desktop.home, desktop.updatedAt],
        initialPageParam: undefined as string | undefined,
        queryFn: ({ pageParam }) => api!.getProjectHistory(session.id, pageParam),
        getNextPageParam: page => page.nextCursor ?? undefined,
        enabled: Boolean(api && online && !desktop.missing),
        retry: false,
        gcTime: 0
    })
    return <main className="mx-auto flex min-h-0 w-full max-w-content flex-1 flex-col">
        <header className="flex min-h-12 items-center gap-3 border-b border-[var(--app-border)] px-3">
            <ControlButton type="button" onClick={onBack} aria-label={t('common.back')} className="px-2 text-xl">‹</ControlButton>
            <h1 className="min-w-0 flex-1 truncate font-semibold">{session.metadata?.name || t('devices.history')}</h1>
            {onNew && <ControlButton type="button" onClick={onNew} className="text-sm text-[var(--app-link)]">{t('newSession.title')}</ControlButton>}
        </header>
        {online && windowsStatus && <div role="status" className="px-4 py-2 text-sm text-[var(--app-hint)]">
            {windowsStatus === 'history' ? t('windows.history')
                : windowsStatus === 'runnerUnavailable' ? t('windows.sessions.desktop.connection.runnerUnavailable')
                : t(`sessions.desktop.connection.${windowsStatus}`)}
            {onRetry && (windowsStatus === 'failed' || windowsStatus === 'runnerUnavailable') &&
                <ControlButton className="ml-2 text-[var(--app-link)]" onClick={onRetry}>{t('sessions.filter.retry')}</ControlButton>}
        </div>}
        <div className="app-scroll-y min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
            {!online && <p role="status">{t('devices.historyOffline')}</p>}
            {online && query.isLoading && <p role="status">{t('misc.loading')}</p>}
            {query.isError && <div role="alert">{query.error.message} <ControlButton className="text-[var(--app-link)]" onClick={() => void query.refetch()}>{t('sessions.filter.retry')}</ControlButton></div>}
            {online && query.hasNextPage && <ControlButton type="button" className="text-sm text-[var(--app-link)]" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t('devices.earlier')}</ControlButton>}
            {online && query.data?.pages.slice().reverse().flatMap(page => page.messages).map((msg, i) => <div key={i}
                className={msg.role === 'user' ? 'ml-auto w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-xl bg-[var(--app-secondary-bg)] px-3 py-2' : 'whitespace-pre-wrap break-words'}>
                {msg.text}
            </div>)}
            {query.isSuccess && !query.data.pages.some(page => page.messages.length) && !query.hasNextPage && <p className="text-sm text-[var(--app-hint)]">{t('devices.noMessages')}</p>}
        </div>
    </main>
}
