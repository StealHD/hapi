import { useTranslation } from '@/lib/use-translation'
import { MachineIcon } from '@/components/icons'

/** Runner presence comes from the Hub's machine directory, independently of the agent session. */
export function MachinePresence({ active, withIcon = false }: { active?: boolean; withIcon?: boolean }) {
    const { t } = useTranslation()
    // Cached host names can outlive a machine registration or arrive before the directory.
    if (typeof active !== 'boolean') return null

    const dot = (
        <span role="img" aria-label={t(active ? 'sessions.activity.hostOnline' : 'sessions.activity.hostOffline')}
            data-machine-presence={active ? 'online' : 'offline'}
            className={`inline-block size-[7px] shrink-0 rounded-full ${active
                ? 'bg-[var(--app-badge-success-text)]'
                : 'border border-[var(--app-hint)]'}`} />
    )
    if (!withIcon) return dot
    return (
        <span className="inline-flex shrink-0 items-center gap-1">
            <MachineIcon className="size-3.5" />
            {dot}
        </span>
    )
}
