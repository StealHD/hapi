import { useId, useMemo, useState, type ReactNode } from 'react'
import type { SessionActivityGrouping } from '@/hooks/useSessionListView'
import { accountStorage } from '@/lib/accountStorage'
import { buildActivityTree, type ActivityProject } from '@/lib/sessionActivity'
import { summarizeGroupMembers } from '@/lib/sessionGroups'
import { getSessionTitle } from '@/lib/sessionTitle'
import { useTranslation } from '@/lib/use-translation'
import type { SessionSummary } from '@/types/api'
import { GlassButton } from './liquid-glass/glass-button'
import { MachineIcon } from './icons'
import { MachinePresence } from './MachinePresence'
import { ControlButton } from './ui/glass-controls'
import { headerLensOptics } from './ui/glass-optics'
import './recent-session-activity.css'

export function ActivityViewToggle(props: {
    value: SessionActivityGrouping
    onChange: (value: SessionActivityGrouping) => void
}) {
    const { t } = useTranslation()
    const byHost = props.value === 'machine'
    return (
        <GlassButton
            material="clear"
            optics={headerLensOptics}
            aria-label={t('sessions.activity.view')}
            aria-pressed={byHost}
            title={t(byHost ? 'sessions.activity.bySession' : 'sessions.activity.byMachine')}
            className="activity-view-toggle workspace-clear-button"
            onClick={() => props.onChange(byHost ? 'session' : 'machine')}
        >
            <svg aria-hidden="true" width="21" height="21" viewBox="0 0 20 20" fill="none"
                stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 5h16M5 10h10M8 15h4" />
            </svg>
        </GlassButton>
    )
}

type RecentRowsProps = {
    sessions: SessionSummary[]
    getVisibleRows: (sessions: SessionSummary[], limit: number) => SessionSummary[]
    renderRow: (session: SessionSummary) => ReactNode
}

function RecentRows({ sessions, getVisibleRows, renderRow }: RecentRowsProps) {
    const { t } = useTranslation()
    const [limit, setLimit] = useState(100)
    const visible = getVisibleRows(sessions, limit)
    return (
        <div className="session-list-recent">
            {visible.map(renderRow)}
            {visible.length < sessions.length && (
                <ControlButton type="button" className="my-2 w-full rounded-lg px-3 py-2 text-sm text-[var(--app-link)]"
                    onClick={() => setLimit(value => value + 100)}>
                    {t('sessions.recent.more', { count: sessions.length - visible.length })}
                </ControlButton>
            )}
        </div>
    )
}

type ActivityProps = RecentRowsProps & {
    matches: SessionSummary[] | null
    getMachineLabel: (id: string) => string
    getMachineActive: (id: string | null) => boolean | undefined
    leaderIdByMember: ReadonlyMap<string, string>
    selectedId?: string | null
    searching: boolean
    storageScope?: string | null
    isUnread: (session: SessionSummary) => boolean
    now?: number
    renderNew: (project: ActivityProject) => ReactNode
    renderAttempt: (project: ActivityProject) => ReactNode
}

function readFolds(key: string): Map<string, boolean> {
    try {
        const entries: unknown = JSON.parse(accountStorage(localStorage).getItem(key) ?? '[]')
        if (Array.isArray(entries)) return new Map(entries.filter(entry =>
            Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'boolean'
        ))
    } catch { /* Private browsing can disable local storage. */ }
    return new Map()
}

function Chevron({ open }: { open: boolean }) {
    return (
        <svg aria-hidden="true" width="13" height="13" viewBox="0 0 12 12" fill="none"
            className={`shrink-0 text-[var(--app-hint)] motion-safe:transition-transform motion-safe:duration-200 ${open ? 'rotate-90' : ''}`}>
            <path d="m4.5 2.5 3.5 3.5-3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
    )
}

function ProjectFolderIcon({ open }: { open: boolean }) {
    return (
        <svg aria-hidden="true" className="activity-project-icon" width="22" height="22" viewBox="0 0 24 24"
            fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            {open ? (
                <>
                    <path fill="none" d="M3 19.7A2 2 0 0 1 2 18V6a2 2 0 0 1 2-2h4.5L11 6.5h6.5a2 2 0 0 1 2 2V10" />
                    <path fillOpacity=".18" d="M3 19.7 5.6 11.4A2 2 0 0 1 7.5 10H21a1 1 0 0 1 .95 1.3l-2.3 7.3a2 2 0 0 1-1.9 1.4H4a2 2 0 0 1-1-.3Z" />
                </>
            ) : (
                <path fillOpacity=".08" d="M2 18V6a2 2 0 0 1 2-2h4.5L11 6.5h9a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z" />
            )}
        </svg>
    )
}

function ProjectSection({ project, open, onToggle, activity }: {
    project: ActivityProject
    open: boolean
    onToggle: () => void
    activity: ActivityProps
}) {
    const { t } = useTranslation()
    const rowsId = useId()
    const aboveOnly = !project.rows.length
    const status = open ? null : summarizeGroupMembers(project.matches, activity.isUnread, activity.now)
    const pending = Boolean(status?.waiting)
    const above = project.shownAbove > 0 ? t('sessions.activity.shownAbove', { count: project.shownAbove }) : null
    return (
        <div data-activity-project={project.directory} data-session-scroll-anchor>
            <div className="activity-project-header">
                <ControlButton type="button" data-glass-flat className="activity-project-toggle"
                    aria-expanded={aboveOnly ? undefined : open} aria-controls={aboveOnly ? undefined : rowsId}
                    disabled={activity.searching || aboveOnly} onClick={onToggle}>
                    <ProjectFolderIcon open={open} />
                    <span className="min-w-0 flex-1 text-left">
                        <span className="block truncate text-[0.9375rem] font-semibold" title={project.directory}>{project.title}</span>
                        {!open && <span className="block truncate text-xs text-[var(--app-hint)]">
                            {getSessionTitle(project.matches[0])}
                        </span>}
                    </span>
                    {pending || status?.working ? (
                        <span className={`shrink-0 text-xs font-medium ${pending ? 'text-[var(--app-badge-warning-text)]' : 'text-[var(--app-badge-success-text)]'}`}>
                            {pending ? t('session.item.pending') : t('session.item.running')}
                        </span>
                    ) : status?.unread ? (
                        <span className="size-1.5 shrink-0 rounded-full bg-[var(--app-link)]" role="img" aria-label={t('sessions.members.unread', { n: status.unread })} />
                    ) : null}
                    <span className="activity-count">{project.matches.length}</span>
                    {!aboveOnly && <Chevron open={open} />}
                </ControlButton>
                {activity.renderNew(project)}
            </div>
            {aboveOnly && <p className="activity-above-only">{above}</p>}
            {activity.renderAttempt(project)}
            {!aboveOnly && (
                <div id={rowsId} hidden={!open} className="activity-project-rows">
                    {open && <>
                        {above && <p className="px-3 py-1 text-xs text-[var(--app-hint)]">{above}</p>}
                        <RecentRows sessions={project.rows} renderRow={activity.renderRow} getVisibleRows={activity.getVisibleRows} />
                    </>}
                </div>
            )}
        </div>
    )
}

export function RecentSessionActivity(props: ActivityProps) {
    const { t } = useTranslation()
    const prefix = useId()
    const storageKey = 'hapi.activity-folds.v1:' + (props.storageScope ?? 'local')
    const [folds, setFolds] = useState(() => readFolds(storageKey))
    const other = t('sessions.activity.other')
    const tree = useMemo(() => props.matches
        ? buildActivityTree(props.matches, props.sessions, props.leaderIdByMember, other)
        : null, [props.matches, props.sessions, props.leaderIdByMember, other])

    if (!tree) return <RecentRows {...props} />

    function remember(id: string, expanded: boolean) {
        const next = new Map(folds).set(id, expanded)
        setFolds(next)
        try {
            accountStorage(localStorage).setItem(storageKey, JSON.stringify([...next]))
        } catch { /* Keep in-memory choices when storage is unavailable. */ }
    }

    return <>{tree.hosts.map((host, index) => {
        const id = host.id ?? '__unknown__'
        const label = host.id === null ? t('sessions.activity.unknownMachine') : props.getMachineLabel(host.id)
        const hostKey = 'host:' + id
        const rowsId = prefix + '-' + index
        const open = props.searching || (folds.get(hostKey) ?? true)
        const projects = host.projects.length
        const projectCount = t(projects === 1 ? 'sessions.activity.projectOne' : 'sessions.activity.projects', { count: projects })
        const sessionCount = t(host.count === 1 ? 'sessions.activity.sessionOne' : 'sessions.activity.sessions', { count: host.count })
        return (
            <div key={hostKey} data-activity-machine-id={id} className="activity-host">
                <ControlButton type="button" data-glass-flat aria-expanded={open} aria-controls={rowsId}
                    disabled={props.searching} className="activity-host-toggle"
                    onClick={() => remember(hostKey, !open)}>
                    <Chevron open={open} />
                    <MachineIcon className="size-4 shrink-0 text-[var(--app-hint)]" />
                    <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate" title={label}>{label}</span>
                        <MachinePresence active={props.getMachineActive(host.id)} />
                    </span>
                    <span className="activity-totals">{projectCount} · {sessionCount}</span>
                </ControlButton>
                <div id={rowsId} hidden={!open}>
                    {open && host.projects.map(project => {
                        const selected = props.selectedId && project.rows.some(row => row.id === props.selectedId)
                        const expanded = project.rows.length > 0 && (props.searching
                            || (folds.get(project.key) ?? (project.key === tree.first || Boolean(selected))))
                        return <ProjectSection key={project.key} project={project} open={expanded} activity={props}
                            onToggle={() => remember(project.key, !expanded)} />
                    })}
                </div>
            </div>
        )
    })}</>
}
