import { ChatPopoverContent } from '@/components/ui/ChatGlassSurface'
import { ControlButton } from '@/components/ui/glass-controls'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentQuotaBucket, AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import * as Popover from '@radix-ui/react-popover'
import { useQuery } from '@tanstack/react-query'
import { useAppContext } from '@/lib/app-context'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'

const QUOTA_REFRESH_INTERVAL_MS = 120_000
const COUNTDOWN_TICK_MS = 30_000
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

const QUOTA_WINDOWS = ['5h', 'weekly'] as const

/** The account-wide 5h and weekly windows for this agent, in that order. */
export function selectComposerQuotaBuckets(
    response: AgentQuotasResponse | undefined,
    agentFlavor: string | null | undefined
): AgentQuotaBucket[] {
    if (!response || !agentFlavor) return []
    const account = response.accounts.find((entry) => entry.agent === agentFlavor)
    // Codex can return valid limits while the separate account read fails.
    if (!account || (account.status !== 'ok' && !(account.agent === 'codex' && account.status === 'error'))) return []
    return QUOTA_WINDOWS.flatMap((window) => {
        const bucket = account.buckets.find((entry) => !entry.group && entry.window === window)
        return bucket ? [bucket] : []
    })
}

/** The two most significant units of a duration: days+hours, hours+minutes, or minutes. */
function durationParts(ms: number): Array<{ unit: 'day' | 'hour' | 'minute'; value: number }> {
    const totalMinutes = Math.max(1, Math.ceil(ms / MINUTE_MS))
    const days = Math.floor(totalMinutes / (DAY_MS / MINUTE_MS))
    const hours = Math.floor((totalMinutes % (DAY_MS / MINUTE_MS)) / 60)
    const minutes = totalMinutes % 60
    const parts = days > 0
        ? [{ unit: 'day' as const, value: days }, { unit: 'hour' as const, value: hours }]
        : hours > 0
            ? [{ unit: 'hour' as const, value: hours }, { unit: 'minute' as const, value: minutes }]
            : [{ unit: 'minute' as const, value: minutes }]
    return parts.filter((part, index) => index === 0 || part.value > 0)
}

/** Localized countdown for the popover, e.g. `2天14小时`, `2 days 14 hours`. */
export function formatLongCountdown(ms: number, locale: string): string {
    const separator = locale.startsWith('zh') ? '' : ' '
    return durationParts(ms)
        .map((part) => new Intl.NumberFormat(locale, { style: 'unit', unit: part.unit, unitDisplay: 'long' }).format(part.value))
        .join(separator)
}

function quotaToneClass(remainingPercent: number): string {
    if (remainingPercent <= 5) return 'text-red-500'
    if (remainingPercent <= 20) return 'text-amber-500'
    return 'text-[var(--app-hint)]'
}

function quotaBarClass(remainingPercent: number): string {
    if (remainingPercent <= 5) return 'bg-red-500'
    if (remainingPercent <= 20) return 'bg-amber-500'
    return 'bg-[var(--app-link)]'
}

function formatResetTime(timestampMs: number): string {
    return new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
    }).format(new Date(timestampMs))
}

function useNow(intervalMs: number): number {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs)
        return () => clearInterval(timer)
    }, [intervalMs])
    return now
}

type QuotaProps = { machineId?: string | null; agentFlavor?: string | null }

export function AgentQuotaStatus(props: QuotaProps & { children: ReactNode }) {
    const { t } = useTranslation()
    const title = t('settings.usage.quotas.title')
    return (
        <Popover.Root>
            <Popover.Trigger asChild>
                <ControlButton type="button" title={title} data-glass-flat
                    className="chat-quota-trigger inline-flex cursor-pointer items-center gap-1.5 rounded-full">
                    {props.children}
                </ControlButton>
            </Popover.Trigger>
            <Popover.Portal>
                <ChatPopoverContent side="top" align="start" sideOffset={8} collisionPadding={12}
                    aria-label={title}
                    className="glass-panel glass-surface z-[72] w-[min(20rem,calc(100vw-1.5rem))] rounded-[22px] text-xs text-[var(--app-fg)] shadow-lg">
                    <div className="max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain rounded-[inherit] p-4">
                        {props.machineId && props.agentFlavor
                            ? <QuotaDetails machineId={props.machineId} agentFlavor={props.agentFlavor} />
                            : t('composer.quota.unavailable')}
                    </div>
                </ChatPopoverContent>
            </Popover.Portal>
        </Popover.Root>
    )
}

// Mount only inside the open popover. The machine endpoint reports the
// Runner's default CLI account, not a verified session/account binding.
function QuotaDetails(props: { machineId: string; agentFlavor: string }) {
    const { api } = useAppContext()
    const { t, locale } = useTranslation()
    const now = useNow(COUNTDOWN_TICK_MS)
    const forceRefresh = useRef(false)
    const query = useQuery({
        queryKey: queryKeys.machineAgentQuotas(props.machineId),
        queryFn: () => {
            const refresh = forceRefresh.current
            forceRefresh.current = false
            return api.getMachineAgentQuotas(props.machineId, refresh)
        },
        staleTime: 60_000,
        refetchInterval: QUOTA_REFRESH_INTERVAL_MS,
        retry: false
    })
    const data = query.isError ? undefined : query.data
    const account = data?.accounts.find(entry => entry.agent === props.agentFlavor)
    const buckets = selectComposerQuotaBuckets(data, props.agentFlavor)
    const status = query.isError ? 'error' : account?.status
    const updatedAt = account?.updatedAt || data?.fetchedAt
    return (
        <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
                <strong className="text-sm">{t('settings.usage.quotas.title')}</strong>
                <ControlButton type="button" disabled={query.isFetching}
                    className="min-h-8 rounded-full px-2 text-[var(--app-link)] disabled:opacity-60"
                    onClick={() => {
                        forceRefresh.current = true
                        void query.refetch()
                    }}>
                    {t(query.isFetching ? 'settings.usage.quotas.refreshing' : 'settings.usage.quotas.refresh')}
                </ControlButton>
            </div>
            <span className="text-[var(--app-hint)]">
                {t('composer.quota.source', { agent: props.agentFlavor === 'codex' ? 'Codex' : props.agentFlavor })}
            </span>
            {!buckets.length && (
                <p role="status">{query.isPending ? t('settings.usage.quotas.loading')
                    : status && status !== 'unavailable' && status !== 'ok'
                        ? t(`settings.usage.quotas.status.${status}`)
                        : t('composer.quota.unavailable')}</p>
            )}
            {buckets.map((bucket) => (
                <div key={bucket.id} className="flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium">{bucket.label}</span>
                        <span className={quotaToneClass(bucket.remainingPercent)}>
                            {t('settings.usage.quotas.remaining', {
                                used: Math.round(bucket.usedPercent), remaining: Math.round(bucket.remainingPercent)
                            })}
                        </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-full bg-[var(--app-subtle-bg)]">
                        <div
                            className={`h-full rounded-full ${quotaBarClass(bucket.remainingPercent)}`}
                            style={{ width: `${Math.max(0, Math.min(100, bucket.usedPercent))}%` }}
                        />
                    </div>
                    {bucket.resetsAt ? (
                        <span className="text-[11px] text-[var(--app-hint)]">
                            {bucket.resetsAt > now
                                ? t('settings.usage.quotas.resetsIn', { time: formatLongCountdown(bucket.resetsAt - now, locale) })
                                : t('settings.usage.quotas.resetsSoon')}
                            {' · '}
                            {formatResetTime(bucket.resetsAt)}
                        </span>
                    ) : null}
                </div>
            ))}
            {updatedAt ? <span className="text-[11px] text-[var(--app-hint)]">
                {t('composer.quota.updated', { time: formatResetTime(updatedAt) })}
            </span> : null}
        </div>
    )
}
