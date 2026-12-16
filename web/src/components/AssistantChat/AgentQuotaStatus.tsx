import { ChatPopoverContent } from '@/components/ui/ChatGlassSurface'
import { ControlButton } from '@/components/ui/glass-controls'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { AgentQuotaBucket, AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import * as Popover from '@radix-ui/react-popover'
import { useQuery } from '@tanstack/react-query'
import { useAppContext } from '@/lib/app-context'
import { useDocumentVisibility } from '@/hooks/useDocumentVisibility'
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
        const bucket = account.buckets.find((entry) => !entry.group && entry.window === window
            && Number.isFinite(entry.remainingPercent) && Number.isFinite(entry.usedPercent))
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

type QuotaProps = { machineId?: string | null; agentFlavor?: string | null; summary?: boolean }

// A machine reports its default CLI accounts. Share the in-flight request and
// cache across sessions, never across different Hub/account scopes.
function useComposerQuota(machineId: string, poll: boolean) {
    const { api } = useAppContext()
    const visible = useDocumentVisibility()
    const force = useRef(false)
    const query = useQuery({
        queryKey: [...queryKeys.machineAgentQuotas(machineId), api.getReadStateScope?.() ?? null],
        queryFn: () => {
            const refresh = force.current
            force.current = false
            return api.getMachineAgentQuotas(machineId, refresh)
        },
        enabled: visible,
        staleTime: 60_000,
        refetchInterval: poll && visible ? QUOTA_REFRESH_INTERVAL_MS : false,
        refetchIntervalInBackground: false,
        retry: false
    })
    return { ...query, refresh: () => {
        if (query.isFetching || !visible) return
        force.current = true
        void query.refetch()
    } }
}

function QuotaRing({ machineId, agentFlavor }: { machineId: string; agentFlavor: string }) {
    const { t } = useTranslation()
    const query = useComposerQuota(machineId, true)
    const buckets = selectComposerQuotaBuckets(query.isError ? undefined : query.data, agentFlavor)
    const description = buckets.map(bucket =>
        t(bucket.window === '5h' ? 'composer.quota.shortWindow' : 'composer.quota.week', {
            percent: Math.round(bucket.remainingPercent)
        })
    ).join(' · ') || t(query.isPending ? 'settings.usage.quotas.loading' : 'composer.quota.unavailable')
    return (
        <svg role="img" aria-label={description} viewBox="0 0 24 24" width="23" height="23"
            className="chat-quota-ring shrink-0 text-[var(--app-icon-fg)]" fill="none">
            {!buckets.length && <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.7"
                opacity=".4" strokeDasharray={query.isPending ? '14 5' : undefined}
                className={query.isPending ? 'origin-center motion-safe:animate-spin' : undefined} />}
            {buckets.map(bucket => {
                const inner = buckets.length > 1 && bucket.window === '5h'
                const remaining = Math.min(100, Math.max(0, bucket.remainingPercent))
                return <g key={bucket.id} data-window={bucket.window} transform="rotate(-90 12 12)"
                    stroke="currentColor" strokeWidth="1.9" className={remaining <= 20 ? quotaToneClass(remaining) : undefined}>
                    <circle cx="12" cy="12" r={inner ? 6.8 : 10} opacity=".18" />
                    <circle cx="12" cy="12" r={inner ? 6.8 : 10} pathLength="100" strokeLinecap="round"
                        opacity={inner && remaining > 20 ? '.68' : '1'} strokeDasharray={remaining + ' 100'}
                        visibility={remaining === 0 ? 'hidden' : undefined} />
                </g>
            })}
            {buckets.length > 0 && <rect x="9.5" y="9.5" width="5" height="5" rx="1"
                transform="rotate(45 12 12)" fill="currentColor" opacity=".55" />}
        </svg>
    )
}

export function AgentQuotaStatus(props: QuotaProps & { children: ReactNode }) {
    const { t } = useTranslation()
    const title = t('settings.usage.quotas.title')
    return (
        <Popover.Root>
            <Popover.Trigger asChild>
                <ControlButton type="button" title={title} data-glass-flat
                    className="chat-quota-trigger inline-flex cursor-pointer items-center gap-1.5 rounded-full">
                    {props.children}
                    {props.summary && props.machineId && props.agentFlavor &&
                        <QuotaRing machineId={props.machineId} agentFlavor={props.agentFlavor} />}
                </ControlButton>
            </Popover.Trigger>
            <Popover.Portal>
                <ChatPopoverContent side="top" align="start" sideOffset={8} collisionPadding={12}
                    aria-label={title} data-usage-panel={props.summary ? 'quota' : undefined}
                    className="glass-panel glass-surface z-[72] w-[min(20rem,calc(100vw-1.5rem))] rounded-[22px] text-xs text-[var(--app-fg)] shadow-lg">
                    <div className="max-h-[var(--radix-popover-content-available-height)] overflow-y-auto overscroll-contain rounded-[inherit] p-4">
                        {props.machineId && props.agentFlavor
                            ? <QuotaDetails machineId={props.machineId} agentFlavor={props.agentFlavor} summary={props.summary} />
                            : t('composer.quota.unavailable')}
                    </div>
                </ChatPopoverContent>
            </Popover.Portal>
        </Popover.Root>
    )
}

function QuotaDetails(props: { machineId: string; agentFlavor: string; summary?: boolean }) {
    const { t, locale } = useTranslation()
    const now = useNow(COUNTDOWN_TICK_MS)
    const query = useComposerQuota(props.machineId, !props.summary)
    const data = query.isError ? undefined : query.data
    const account = data?.accounts.find(entry => entry.agent === props.agentFlavor)
    const buckets = selectComposerQuotaBuckets(data, props.agentFlavor)
    const status = query.isError ? 'error' : account?.status
    const updatedAt = account?.updatedAt || data?.fetchedAt
    return (
        <div className="composer-quota-content flex flex-col gap-3">
            <div className="composer-info-heading flex items-center justify-between gap-2">
                <strong className="text-sm">{t('settings.usage.quotas.title')}</strong>
                <ControlButton type="button" disabled={query.isFetching}
                    className="min-h-8 rounded-full px-2 text-[var(--app-link)] disabled:opacity-60"
                    onClick={query.refresh}>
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
                <div key={bucket.id} className="composer-quota-window flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium">{!props.summary ? bucket.label : buckets.length > 1
                            ? t(bucket.window === '5h' ? 'composer.quota.inner' : 'composer.quota.outer')
                            : t(bucket.window === '5h' ? 'composer.quota.fiveHours' : 'composer.quota.weekly')}</span>
                        <span className={quotaToneClass(bucket.remainingPercent)}>
                            {t('settings.usage.quotas.remaining', {
                                used: Math.round(bucket.usedPercent), remaining: Math.round(bucket.remainingPercent)
                            })}
                        </span>
                    </div>
                    <div className="composer-quota-meter h-1.5 overflow-hidden rounded-full bg-[var(--app-subtle-bg)]">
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
