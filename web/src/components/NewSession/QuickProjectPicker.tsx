import { PlusIcon, SearchIcon } from '@/components/icons'
import { Spinner } from '@/components/Spinner'
import { ControlButton, ControlInput } from '@/components/ui/glass-controls'
import '@/components/settings/settings-surfaces.css'
import { useMemo, useState } from 'react'
import { isCodexWorktreePath, MACHINE_CAPABILITIES } from '@hapi/protocol'
import type { SessionGroup } from '@/components/SessionList'
import {
    getQuickProjectKey,
    quickProjectUnavailable,
    type QuickProjectAttempt,
    type QuickProjectTarget,
} from '@/hooks/useQuickProjectSession'
import { useTranslation } from '@/lib/use-translation'
import type { Machine } from '@/types/api'

type Project = QuickProjectTarget & { key: string; name: string; machine: Machine }

export function collectQuickProjects(
    machines: readonly Machine[],
    groups: readonly Pick<SessionGroup, 'machineId' | 'directory' | 'displayName'>[]
): Project[] {
    const projects = new Map<string, Project>()
    const machinesById = new Map(machines.map(machine => [machine.id, machine]))
    const addRoot = (machine: Machine, directory: string, name: string) => {
        if (directory === 'Other' || isCodexWorktreePath(directory)) return
        const key = getQuickProjectKey({ machineId: machine.id, directory })
        if (!projects.has(key)) projects.set(key, { key, machine, machineId: machine.id, directory, name })
    }
    for (const machine of machines) {
        const metadata = machine.metadata
        const catalog = metadata?.codexProjects
        if (!catalog || !(metadata.projectIndexHome
            ? metadata.projectIndexHome === catalog.home
            : metadata.capabilities?.includes(MACHINE_CAPABILITIES.CodexDesktop))) continue
        for (const project of catalog.projects) {
            for (const root of project.roots) addRoot(machine, root, project.name)
        }
    }
    for (const group of groups) {
        const machine = group.machineId ? machinesById.get(group.machineId) : undefined
        if (machine) addRoot(machine, group.directory, group.displayName)
    }
    return [...projects.values()].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}

export function QuickProjectPicker(props: {
    projects: readonly Project[]
    machineLabelsById: Record<string, string>
    attempts: Record<string, QuickProjectAttempt>
    isLoading: boolean
    pending: boolean
    onCreate: (target: QuickProjectTarget) => void
}) {
    const { t } = useTranslation()
    const [query, setQuery] = useState('')
    const normalizedQuery = query.trim().toLocaleLowerCase()
    const projects = useMemo(() => props.projects.flatMap(project => {
        const machineLabel = props.machineLabelsById[project.machineId]
            || project.machine.metadata?.displayName || project.machine.metadata?.host || project.machineId
        if (![project.name, project.directory, machineLabel].some(label =>
            label.toLocaleLowerCase().includes(normalizedQuery)
        )) return []
        return [{ project, machineLabel }]
    }), [props.projects, props.machineLabelsById, normalizedQuery])

    return (
        <section className="mx-auto w-full max-w-[44rem] space-y-3 p-4">
            <div className="project-search-sticky">
                <div className="glass-capsule project-search-field">
                    <SearchIcon className="size-[19px] shrink-0" />
                    <ControlInput
                        data-glass-flat=""
                        type="search"
                        aria-label={t('newSession.quick.search')}
                        placeholder={t('newSession.quick.search')}
                        value={query}
                        onChange={event => setQuery(event.target.value)}
                        className="h-11 min-w-0 flex-1 bg-transparent text-base text-[var(--app-fg)] placeholder:text-[var(--app-hint)]"
                    />
                </div>
            </div>
            {projects.length > 0 ? (
                <ul className="settings-group">
                    {projects.map(({ project, machineLabel }) => {
                        const attempt = props.attempts[project.key]
                        const unavailable = quickProjectUnavailable(project.machine, project.directory)
                        const status = attempt?.state === 'creating' ? t('newSession.creating')
                            : attempt?.message ?? (unavailable ? t(unavailable) : null)
                        return (
                            <li key={project.key} className="px-1">
                                <ControlButton
                                    type="button"
                                    disabled={props.pending || Boolean(unavailable) || attempt?.state === 'unconfirmed'}
                                    onClick={() => props.onCreate({ machineId: project.machineId, directory: project.directory })}
                                    data-glass-flat=""
                                    className="settings-action flex min-h-14 w-full items-center justify-between gap-3 rounded-[18px] px-3 py-2.5 text-left disabled:opacity-60"
                                >
                                    <span className="min-w-0">
                                        <span className="block truncate text-sm font-medium">{project.name}</span>
                                        <span className="block break-all text-xs text-[var(--app-hint)]">{machineLabel} · {project.directory}</span>
                                    </span>
                                    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--app-secondary-bg)] text-[var(--app-fg)] ring-1 ring-[var(--app-border)]">
                                        {attempt?.state === 'creating' ? <Spinner size="sm" label={null} /> : <PlusIcon className="size-4" />}
                                    </span>
                                </ControlButton>
                                {status ? (
                                    <p role={attempt?.state === 'failed' || attempt?.state === 'unconfirmed' ? 'alert' : 'status'}
                                        className="break-words px-3 pb-2 text-xs text-[var(--app-hint)]">{status}</p>
                                ) : null}
                            </li>
                        )
                    })}
                </ul>
            ) : (
                <p role="status" className="px-1 py-2 text-sm text-[var(--app-hint)]">
                    {t(props.isLoading ? 'misc.loading' : normalizedQuery ? 'newSession.quick.noMatches' : 'newSession.quick.empty')}
                </p>
            )}
        </section>
    )
}
