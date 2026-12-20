import { ChatPopoverContent } from '@/components/ui/ChatGlassSurface'
import * as Popover from '@radix-ui/react-popover'
import type { DesktopHistoryStatus } from '@/hooks/useDesktopHistoryRecheck'
import { useTranslation } from '@/lib/use-translation'
import type { Session } from '@/types/api'
import { GlassButton } from './liquid-glass/glass-button'
import { ControlButton } from './ui/glass-controls'
import './machine-host-icon.css'

export type DesktopControlState = {
    history?: DesktopHistoryStatus
    retry?: () => void
    pending?: boolean
}

const colors = {
    queue: 'bg-blue-500', view: 'bg-sky-500', desktop: 'bg-violet-500', background: 'bg-emerald-500',
    idle: 'bg-slate-400', runnerUnavailable: 'bg-slate-400', readOnly: 'bg-red-500', failed: 'bg-red-500',
    connecting: 'bg-amber-500', checking: 'bg-amber-500', reconnecting: 'bg-amber-500'
}

export function DesktopControl({ session, machine, machineActive, history, retry, pending }: DesktopControlState & {
    session: Session
    machine: string | null
    machineActive?: boolean | null
}) {
    const { t } = useTranslation()
    const mode = session.active ? session.metadata?.codexDesktop?.mode ?? 'view' : 'idle'
    const state = history ?? mode
    const windows = session.metadata?.codexDesktop?.projectIndex === true
    const showHost = state !== 'background' && state !== 'readOnly'
    const busy = state === 'connecting' || state === 'checking' || state === 'reconnecting'
    const description = history ? t(`sessions.desktop.connection.${history}`) : t(`sessions.desktop.${mode}`)
    const title = t('sessions.control.title')
    const name = state === 'queue' ? (windows ? 'Windows' : 'Mac') : state === 'background' ? 'HAPI'
        : state === 'view' || state === 'desktop' || state === 'readOnly' || state === 'failed'
            ? t(`sessions.control.${state}`)
            : busy ? t('sessions.control.busy') : t('misc.offline')
    return (
        <Popover.Root>
            <Popover.Trigger asChild>
                <GlassButton size="sm" material="clear" className="workspace-clear-button chat-header-action"
                    data-testid="desktop-control" data-control-state={state} title={description}
                    aria-label={`${title} · ${description}`}>
                    <span className="machine-host-icon chat-control-icon" aria-hidden="true"
                        data-machine-platform={showHost ? windows ? 'win32' : 'darwin' : undefined}>
                        {showHost ? <span className="machine-host-logo" /> : (
                            <svg viewBox="0 0 24 24" stroke="currentColor" fill="none"
                                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                                {state === 'background' ? (
                                    <><rect x="5.5" y="2" width="13" height="20" rx="3" /><path d="M11 18h2" /></>
                                ) : (
                                    <><rect x="4" y="10" width="16" height="11" rx="3" /><path d="M7 10V7a5 5 0 1 1 10 0v3" /></>
                                )}
                            </svg>
                        )}
                        <span aria-hidden="true" className={`chat-control-dot size-2 rounded-full ${colors[state]} ${busy ? 'motion-safe:animate-pulse' : ''}`} />
                    </span>
                </GlassButton>
            </Popover.Trigger>
            <Popover.Portal>
                <ChatPopoverContent side="bottom" sideOffset={8} collisionPadding={12} aria-label={title}
                    className="glass-panel glass-surface z-[72] flex w-[min(18rem,calc(100vw-1.5rem))] flex-col gap-2 rounded-[22px] p-4 text-sm text-[var(--app-fg)] shadow-lg">
                    <div className="flex items-center gap-2">
                        <span className={`size-2 shrink-0 rounded-full ${colors[state]}`} />
                        <strong>{name}</strong>
                        <span className="ml-auto truncate text-xs text-[var(--app-hint)]">{machine}</span>
                        {machineActive != null && state !== 'runnerUnavailable' && (
                            <span className="shrink-0 text-xs text-[var(--app-hint)]">
                                {t(machineActive ? 'misc.online' : 'misc.offline')}
                            </span>
                        )}
                    </div>
                    <p role="status">{description}</p>
                    <p className="text-xs leading-relaxed text-[var(--app-hint)]">
                        {history ? t('sessions.control.browseOnly') : t(`sessions.control.actions.${mode}`)}
                    </p>
                    {retry && !busy && state !== 'readOnly' && (
                        <Popover.Close asChild>
                            <ControlButton type="button" disabled={pending} onClick={retry}
                                className="min-h-10 rounded-full bg-[var(--app-subtle-bg)] text-[var(--app-link)]">
                                {t('chat.sendError.sessionInactive.action')}
                            </ControlButton>
                        </Popover.Close>
                    )}
                </ChatPopoverContent>
            </Popover.Portal>
        </Popover.Root>
    )
}
