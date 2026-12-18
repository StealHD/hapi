import { useEffect, useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import type { AgentState } from '@/types/api'
import { useDocumentVisibility } from '@/hooks/useDocumentVisibility'
import { useHubClock } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'
import { ControlButton } from '@/components/ui/glass-controls'
import { ChatPopoverContent } from '@/components/ui/ChatGlassSurface'

export function formatTurnTokens(total: number) {
    if (total < 1000) return String(total)
    if (total < 999_950) return Number((total / 1000).toFixed(1)) + 'K'
    return Number((total / 1_000_000).toFixed(2)) + 'M'
}

export function formatTurnElapsed(ms: number) {
    const seconds = Math.max(0, Math.round(ms / 1000))
    const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
    if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
    return parts.map(value => String(value).padStart(2, '0')).join(':')
}

export function TurnElapsed({ startedAt }: { startedAt: number }) {
    const clock = useHubClock()
    const visible = useDocumentVisibility()
    const [tick, setTick] = useState(0)
    useEffect(() => {
        if (!visible) return
        // Round at the same half-second boundary as formatTurnElapsed, even
        // when the details popover mounts partway through a running turn.
        const elapsed = Math.max(0, (clock?.now() ?? Date.now()) - startedAt)
        const delay = Math.ceil(1000 - (elapsed + 500) % 1000)
        const timer = window.setTimeout(() => setTick(tick + 1), delay)
        return () => window.clearTimeout(timer)
    }, [visible, clock, startedAt, tick])
    return <span className="tabular-nums">{formatTurnElapsed((clock?.now() ?? Date.now()) - startedAt)}</span>
}

export function CodexTurnUsageButton({ state, thinking }: { state?: AgentState | null; thinking?: boolean }) {
    const { t, locale } = useTranslation()
    const active = state?.codexActiveTurnId
    const native = state?.codexTurnUsage
    // A newly accepted prompt can precede its first native response.
    const usage = native && (active ? active === native.turnId : !thinking && native.finished) ? native : null
    const running = !!active && usage?.finished === false
    const label = t('composer.turnUsage')
    const scope = t(usage?.finished || (!active && !thinking) ? 'composer.recentTurn' : 'composer.currentTurn')
    const sessionTotal = state?.codexSessionTokens
    const number = (value?: number | null) => value == null ? '—' : value.toLocaleString(locale)
    const total = usage ? usage.input + usage.output : null
    return (
        <Popover.Root>
            <Popover.Trigger asChild>
                <ControlButton type="button" data-glass-flat data-testid="codex-turn-usage"
                    aria-label={label} title={scope} aria-description={scope + ' · ' + number(total)}
                    className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
                    {total == null ? 'Token' : formatTurnTokens(total)}
                </ControlButton>
            </Popover.Trigger>
            <Popover.Portal>
                <ChatPopoverContent side="top" align="end" sideOffset={8} collisionPadding={12} aria-label={label}
                    data-usage-panel="tokens" className="glass-panel glass-surface z-[72] shadow-lg">
                    <div>
                        <div className="composer-info-heading flex items-center justify-between gap-2">
                            <strong>{t('composer.sessionTokens')}</strong>
                            <strong className="tabular-nums">{number(sessionTotal)}</strong>
                        </div>
                        <div className="composer-info-heading mt-2 flex items-center justify-between gap-2">
                            <strong>{scope}</strong><strong className="tabular-nums">{number(total)}</strong>
                        </div>
                        {usage ? <dl className="composer-info-values">
                            <dt>{t('composer.turnInput')}</dt><dd>{number(usage.input)}</dd>
                            <dt className="composer-info-sub">{t('composer.turnCached')}</dt>
                            <dd className="composer-info-sub">{number(usage.cached)}</dd>
                            <dt>{t('composer.turnOutput')}</dt><dd>{number(usage.output)}</dd>
                            <dt className="composer-info-sub">{t('composer.turnReasoning')}</dt>
                            <dd className="composer-info-sub">{number(usage.reasoning)}</dd>
                            <dt className="composer-info-rule" aria-hidden="true" />
                            <dt>{t('composer.turnCalls')}</dt><dd>{number(usage.calls)}</dd>
                            <dt>{t('composer.turnTime')}</dt>
                            <dd>{running && usage.startedAt ? <TurnElapsed startedAt={usage.startedAt} />
                                : usage.durationMs == null ? '—' : formatTurnElapsed(usage.durationMs)}</dd>
                        </dl> : <p className="mt-3 text-[var(--app-hint)]">{t('composer.turnUnavailable')}</p>}
                    </div>
                </ChatPopoverContent>
            </Popover.Portal>
        </Popover.Root>
    )
}
