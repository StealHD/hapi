import { ControlButton } from '@/components/ui/glass-controls'
import { useMemo, useState, type ReactNode } from 'react'
import type { Machine } from '@/types/api'
import { accountStorage } from '@/lib/accountStorage'
import { useTranslation } from '@/lib/use-translation'
import { formatMachineHealthInline, getMachinePlatform, presentMachineHealth } from '@/lib/machineHealth'
import { MACHINE_CAPABILITIES, isCodexWorktreePath, projectPathKey } from '@hapi/protocol'
import type { SessionGroup } from './SessionList'
import { MachinePresence } from './MachinePresence'

const storageKey = 'hapi-device-sections'
const unknown = '__unknown__'

function initialExpansion(): Record<string, boolean> {
    try {
        const value: unknown = JSON.parse(accountStorage(localStorage).getItem(storageKey) ?? '{}')
        return value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).filter(([, expanded]) => typeof expanded === 'boolean')) : {}
    } catch { return {} }
}

export function DeviceProjectList(props: {
    machines: Record<string, Machine>
    groups: SessionGroup[]
    allGroups: SessionGroup[]
    labels: Record<string, string>
    filter: string | null
    searching: boolean
    includeEmpty: boolean
    codexOrder: boolean
    renderGroup: (group: SessionGroup) => ReactNode
}) {
    const { t } = useTranslation()
    const [expansion, setExpansion] = useState(initialExpansion)
    const sections = useMemo(() => {
        const ids = new Set([...Object.keys(props.machines), ...props.allGroups.map(group => group.machineId ?? unknown)])
        return [...ids].map(id => {
            const machine = props.machines[id]
            const meta = machine?.metadata
            const title = props.labels[id] || meta?.displayName || meta?.host || (id === unknown ? t('machine.unknown') : id.slice(0, 8))
            const catalog = meta?.codexProjects
            const currentCatalog = catalog && (meta?.projectIndexHome ? meta.projectIndexHome === catalog.home : meta?.capabilities?.includes(MACHINE_CAPABILITIES.CodexDesktop))
                ? catalog : null
            const groups = props.groups.filter(group => (group.machineId ?? unknown) === id)
            const all = props.allGroups.filter(group => (group.machineId ?? unknown) === id)
            const roots = new Set(all.map(group => projectPathKey(group.directory)))
            const extras = (currentCatalog?.projects ?? []).flatMap((entry, position) => {
                const root = entry.roots.find(path => !isCodexWorktreePath(path))
                if (!root || roots.has(projectPathKey(root))) return []
                roots.add(projectPathKey(root))
                return [{ key: JSON.stringify([id, entry.id]), machineId: id, directory: root, displayName: entry.name,
                    codexProject: { id: entry.id, name: entry.name, root, position }, sessions: [], latestOrderAt: 0,
                    hasActiveSession: false, hasPinnedSession: false } satisfies SessionGroup]
            })
            const visible = props.includeEmpty ? [...groups, ...extras] : groups
            if (props.includeEmpty && props.codexOrder && currentCatalog) visible.sort((a, b) =>
                (a.codexProject?.position ?? Infinity) - (b.codexProject?.position ?? Infinity))
            return { id, title, machine, meta, catalog: currentCatalog, groups: visible, projectCount: roots.size,
                count: all.reduce((sum, group) => sum + group.sessions.length, 0) }
        }).filter(s => (!props.filter || s.id === props.filter) && (!props.searching || s.groups.length))
            .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
    }, [props.machines, props.groups, props.allGroups, props.labels, props.filter, props.includeEmpty, props.codexOrder, props.searching, t])
    const toggle = (id: string, open: boolean) => {
        const next = { ...expansion, [id]: !open }
        setExpansion(next)
        try { accountStorage(localStorage).setItem(storageKey, JSON.stringify(next)) } catch { /* Private browsing */ }
    }
    return <>{sections.map(({ id, title, machine, meta, catalog, groups, projectCount, count }) => {
        const open = props.searching || props.filter === id || (expansion[id] ?? sections.length === 1)
        const capable = meta?.capabilities?.includes(MACHINE_CAPABILITIES.CodexProjectIndex)
        const legacy = meta?.capabilities?.includes(MACHINE_CAPABILITIES.CodexDesktop)
        const status = meta?.projectIndexStatus
        const issue = capable && !meta?.projectIndexHome && !legacy ? 'consent'
            : status?.state === 'unavailable' && status.home === meta?.projectIndexHome ? 'unavailable'
            : !catalog ? (capable || legacy ? 'waiting' : 'upgrade') : null
        const health = machine ? presentMachineHealth(machine.health, getMachinePlatform(machine)) : null
        return <section key={id} data-device-id={id} className="min-w-0">
            <ControlButton type="button" aria-expanded={open} onClick={() => toggle(id, open)}
                data-glass-flat
                className="flex min-h-10 w-full flex-wrap items-center gap-x-2 rounded-lg px-2 text-left hover:bg-[var(--app-secondary-bg)]">
                <span aria-hidden="true" className="text-[var(--app-hint)]">{open ? '▾' : '▸'}</span>
                <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-semibold">{title}</span>
                    <MachinePresence active={machine?.active} />
                    {sections.length === 1 && <span className="shrink-0 text-xs text-[var(--app-hint)]">({count})</span>}
                </span>
                <span className="text-xs text-[var(--app-hint)]">{t('devices.counts', { projects: catalog || projectCount ? projectCount : '—', sessions: count })}</span>
                {health && <span className="truncate text-xs text-[var(--app-hint)]">{formatMachineHealthInline(health, t('machine.health.diskInline'))}</span>}
            </ControlButton>
            {issue && <p role="status" className="px-4 pb-1 text-xs text-[var(--app-hint)]">{t(`devices.${issue}`)}</p>}
            {open && <div className="ml-3 border-l border-[var(--app-border)] pl-1">
                {!machine?.active && status?.syncedAt && <p className="px-2 text-xs text-[var(--app-hint)]">{t('devices.lastSync', { time: new Date(status.syncedAt).toLocaleString() })}</p>}
                {groups.map(props.renderGroup)}
                {!issue && !groups.length && <p className="px-2 py-1 text-xs text-[var(--app-hint)]">{t('devices.empty')}</p>}
            </div>}
        </section>
    })}</>
}
