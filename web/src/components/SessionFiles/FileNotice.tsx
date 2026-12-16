import { useId, useState } from 'react'
import { GlassCard } from '@/components/liquid-glass/glass-card'
import { surfaceOptics } from '@/components/ui/glass-optics'
import '@/components/ui/chat-glass.css'
import { ControlButton } from '@/components/ui/glass-controls'
import { ExpandableErrorMessage } from '@/components/ExpandableErrorMessage'
import { useStandaloneDisplayMode } from '@/hooks/useStandaloneDisplayMode'
import { useMachines } from '@/hooks/queries/useMachines'
import { useTranslation } from '@/lib/use-translation'
import type { ApiClient } from '@/api/client'

export function useFileHostOffline(api: ApiClient | null, machineId?: string) {
    const { machines } = useMachines(api, Boolean(machineId), true)
    return machines.find(machine => machine.id === machineId)?.active === false
}

type FileNoticeProps = {
    kind: 'git' | 'partial' | 'directory' | 'search' | 'file' | 'diff'
    detail: string
    offline?: boolean
    retry: () => Promise<unknown>
}

export function FileNotice(props: FileNoticeProps) {
    const { t } = useTranslation()
    const standalone = useStandaloneDisplayMode()
    const [expandedDetail, setExpandedDetail] = useState<string | null>(null)
    const [pending, setPending] = useState(false)
    const id = useId()
    const expanded = expandedDetail === props.detail
    const offline = props.offline || /machine[_ ](?:is )?offline|host is offline/i.test(props.detail)
    const title = t(offline ? 'files.notice.offline' : `files.notice.${props.kind}`)
    const retry = async () => {
        if (pending) return
        setPending(true)
        setExpandedDetail(null)
        try {
            await props.retry()
        } finally {
            setPending(false)
        }
    }
    if (!standalone) {
        return <ExpandableErrorMessage message={props.detail}
            expandLabel={t('files.changes.expandError')} collapseLabel={t('files.changes.collapseError')}
            className="rounded-md bg-amber-500/10 px-3 py-2 text-xs text-[var(--app-hint)]" />
    }
    return (
        <GlassCard material="tinted" optics={surfaceOptics} data-chat-glass="" data-glass-skip=""
            data-file-notice={props.kind} style={{ borderRadius: 20 }}
            className="glass-panel relative isolate min-w-0 overflow-clip px-4 pt-3 pb-1 text-sm text-[var(--app-fg)]">
            <div role="alert" className="flex min-w-0 items-center gap-2 font-medium">
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
                    strokeLinecap="round" className="size-[18px] shrink-0 text-amber-500">
                    <path d="M10.2 4.2a2 2 0 0 1 3.6 0l8 14a2 2 0 0 1-1.8 3H4a2 2 0 0 1-1.8-3zM12 9v5m0 3h.01" />
                </svg>
                <span className="min-w-0 break-words">{title}</span>
            </div>
            <div className="flex items-center justify-between gap-2 pl-[26px] text-[13px]">
                <ControlButton type="button" data-glass-flat aria-expanded={expanded} aria-controls={id}
                    className="min-h-10 text-[var(--app-icon-fg)]" onClick={() => setExpandedDetail(expanded ? null : props.detail)}>
                    {t(expanded ? 'files.notice.hide' : 'files.notice.details')}
                </ControlButton>
                <ControlButton type="button" data-glass-flat disabled={pending} onClick={retry}
                    className="min-h-10 min-w-11 font-medium text-[var(--app-link)] disabled:opacity-60">
                    {t(pending ? 'files.notice.retrying' : 'button.retry')}
                </ControlButton>
            </div>
            <div hidden={!expanded} id={id} className="max-h-[30dvh] overflow-y-auto overscroll-contain border-t border-[var(--app-divider)] py-3 font-mono text-xs whitespace-pre-wrap text-[var(--app-icon-fg)] [overflow-wrap:anywhere]">
                {expanded && props.detail}
            </div>
        </GlassCard>
    )
}
