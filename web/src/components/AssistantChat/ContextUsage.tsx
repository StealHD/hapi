import { ChatPopoverContent, useChatGlass } from '@/components/ui/ChatGlassSurface'
import { useRef, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import type { AgentState } from '@/types/api'
import type { LatestUsage } from '@/chat/reducer'
import type { CodexContextUsage } from '@hapi/protocol/schemas'
import { getContextBudgetTokens } from '@/chat/modelConfig'
import { ControlButton } from '@/components/ui/glass-controls'
import { useTranslation } from '@/lib/use-translation'

const CONTEXT_WARNING_THRESHOLD_PERCENT = 70
const CONTEXT_DANGER_THRESHOLD_PERCENT = 90

export function getContextWarning(contextSize: number, maxContextSize: number): { color: string } {
    const percentageUsed = (contextSize / maxContextSize) * 100

    if (percentageUsed >= CONTEXT_DANGER_THRESHOLD_PERCENT) {
        return { color: 'text-[var(--app-badge-error-text)]' }
    } else if (percentageUsed >= CONTEXT_WARNING_THRESHOLD_PERCENT) {
        return { color: 'text-[var(--app-badge-warning-text)]' }
    } else {
        return { color: 'text-[var(--app-icon-fg)]' }
    }
}

function formatTokenCount(value: number): string {
    if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
    if (value >= 1_000) return `${Math.round(value / 1_000)}k`
    return String(value)
}

function getContextPercentages(contextSize: number, maxContextSize: number): {
    usedPercentage: number
    remainingPercentage: number
} {
    const usedPercentage = Math.min(100, Math.max(0, Math.round((contextSize / maxContextSize) * 100)))
    return { usedPercentage, remainingPercentage: 100 - usedPercentage }
}

export function formatContextUsageLabel(contextSize: number, maxContextSize: number | null | undefined): string {
    if (!maxContextSize) return `${formatTokenCount(contextSize)} used`
    const { usedPercentage } = getContextPercentages(contextSize, maxContextSize)
    return `${usedPercentage}% · ${formatTokenCount(contextSize)} / ${formatTokenCount(maxContextSize)}`
}

export function getContextUsageDetails(
    contextSize: number,
    maxContextSize: number | null | undefined,
    contextCacheRead: number | null | undefined
): {
    cacheRead: string | null
    used: string
    usedPercentage: number | null
    remaining: string | null
    remainingPercentage: number | null
} {
    const cacheRead = contextCacheRead != null && contextCacheRead >= 0 ? formatTokenCount(contextCacheRead) : null
    if (!maxContextSize) {
        return {
            cacheRead,
            used: formatTokenCount(contextSize),
            usedPercentage: null,
            remaining: null,
            remainingPercentage: null
        }
    }

    const { usedPercentage, remainingPercentage } = getContextPercentages(contextSize, maxContextSize)
    return {
        cacheRead,
        used: formatTokenCount(contextSize),
        usedPercentage,
        remaining: formatTokenCount(Math.max(0, maxContextSize - contextSize)),
        remainingPercentage
    }
}

// Codex message windows can contain only an old or cumulative billing event.
// The verified root snapshot is session state, independent of the loaded page.
export function sessionContextUsage(flavor: string | null, state: AgentState | null | undefined, latest: LatestUsage | null) {
    return flavor === 'codex' ? state?.codexContextUsage : latest
}

export type ContextUsage = {
    phoneLayout?: boolean
    contextSource?: CodexContextUsage['source']
    contextSize?: number
    contextCacheRead?: number
    contextWindow?: number | null
    /** Use the model from the message reporting usage when available. */
    contextModel?: string | null
    agentFlavor?: string | null
}

export function ContextRing({ percent }: { percent: number | null }) {
    return (
        <svg width="19" height="19" viewBox="0 0 20 20" fill="none" stroke="currentColor"
            strokeWidth="2.8" aria-hidden="true">
            <circle cx="10" cy="10" r="7" opacity={percent === null ? .6 : .27}
                strokeDasharray={percent === null ? '3.5 2' : undefined} />
            {percent !== null && percent > 0 && (
                <circle cx="10" cy="10" r="7" pathLength="100" strokeDasharray={percent + ' 100'}
                    transform="rotate(-90 10 10)" />
            )}
        </svg>
    )
}

export function ContextUsageButton(props: ContextUsage) {
    const { t } = useTranslation()
    const compact = useChatGlass() && props.phoneLayout
    const trigger = useRef<HTMLButtonElement>(null)
    const [sideOffset, setSideOffset] = useState(8)

    // Clear the draft and status controls when there's room above the composer.
    function positionDetails(open: boolean) {
        if (!open || !trigger.current) return
        const top = trigger.current.closest('.chat-composer-shell')?.getBoundingClientRect().top
        const available = (top ?? 0) - (window.visualViewport?.offsetTop ?? 0)
        setSideOffset(top !== undefined && available >= 180
            ? Math.max(8, trigger.current.getBoundingClientRect().top - top + 4)
            : 8)
    }

    const { contextSize, contextWindow, contextCacheRead, contextModel, agentFlavor, contextSource } = props
    const size = contextSize !== undefined && Number.isSafeInteger(contextSize) && contextSize >= 0 ? contextSize : undefined
    const reported = contextWindow && Number.isSafeInteger(contextWindow) && contextWindow > 0 ? contextWindow : null
    const budget = reported ?? getContextBudgetTokens(contextModel, agentFlavor)
    // Other providers' timeline reducer normalizes missing cache data to zero.
    const cache = contextSource ? contextCacheRead : contextCacheRead || undefined
    const details = size === undefined ? null : getContextUsageDetails(size, budget, cache)
    const percent = details?.usedPercentage ?? null
    const estimatedWindow = reported === null && percent !== null
    const estimated = estimatedWindow || contextSource === 'compaction'
    const source = contextSource === 'live' ? t('misc.contextLive')
        : contextSource === 'rollout' ? t('misc.contextHistory')
        : contextSource === 'compaction' ? t('misc.contextCompaction')
        : null
    const label = t('misc.contextDetails')
    const used = !details ? t('misc.contextUnavailable')
        : percent === null ? t('misc.contextUsedTokens', { value: details.used })
        : t('misc.contextUsed', { value: details.used, percent })
    const windowLabel = budget && details
        ? estimatedWindow ? t('misc.contextEstimate', { value: formatTokenCount(budget) }) : formatTokenCount(budget)
        : null
    const summary = size !== undefined && budget ? formatContextUsageLabel(size, budget) : used
    const tone = size !== undefined && budget ? getContextWarning(size, budget).color : 'text-[var(--app-icon-fg)]'

    return (
        <Popover.Root onOpenChange={positionDetails}>
            <Popover.Trigger asChild>
                <ControlButton type="button" ref={trigger} className={'composer-selector composer-context ' + tone}
                    aria-label={label} aria-description={estimated ? t('misc.contextEstimate', { value: used }) : used}
                    title={label + ' · ' + (estimated ? t('misc.contextEstimate', { value: summary }) : summary)}>
                    <ContextRing percent={percent} />
                </ControlButton>
            </Popover.Trigger>
            <Popover.Portal>
                <ChatPopoverContent side="top" sideOffset={sideOffset} collisionPadding={12} aria-label={label}
                    data-usage-panel={compact ? 'context' : undefined}
                    className="glass-panel glass-surface composer-context-details rounded-[22px] z-[72] animate-menu-pop">
                    {compact ? (
                        <div>
                            <div className="composer-info-heading">{label}</div>
                            {details ? (
                                <dl className="composer-info-values">
                                    {windowLabel && <><dt>{t('composer.contextWindow')}</dt><dd>{windowLabel}</dd></>}
                                    {details.cacheRead && <><dt>{t('composer.contextCache')}</dt><dd>{details.cacheRead}</dd></>}
                                    <dt>{t('composer.contextUsed')}</dt>
                                    <dd>{details.used}{percent != null && <span> {percent}%</span>}</dd>
                                    {details.remaining && details.remainingPercentage != null && (
                                        <><dt>{t('composer.contextLeft')}</dt>
                                            <dd>{details.remaining}<span> {details.remainingPercentage}%</span></dd></>
                                    )}
                                </dl>
                            ) : <p className="mt-2">{used}</p>}
                            {source && details && <p className="composer-info-source">{source}</p>}
                        </div>
                    ) : (
                        <>
                            <div className="font-medium">{label}</div>
                            {windowLabel && <span>{t('misc.contextWindow', { value: windowLabel })}</span>}
                            <div className="flex flex-col gap-1 text-[var(--app-icon-fg)]">
                                {details?.cacheRead && <span>{t('misc.contextCache', { value: details.cacheRead })}</span>}
                                <span>{used}</span>
                                {details?.remaining && details.remainingPercentage !== null && (
                                    <span>{t('misc.contextRemaining', { value: details.remaining, percent: details.remainingPercentage })}</span>
                                )}
                            </div>
                            {source && details ? (
                                <span className="text-xs text-[var(--app-hint)]">{source}</span>
                            ) : null}
                        </>
                    )}
                </ChatPopoverContent>
            </Popover.Portal>
        </Popover.Root>
    )
}
