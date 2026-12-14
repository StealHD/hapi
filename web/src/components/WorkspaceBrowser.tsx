import { GlassButtonGroup, GlassButtonGroupItem } from './liquid-glass/glass-button-group'
import { MachineIcon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { ControlButton } from '@/components/ui/glass-controls'
import { accountStorage } from '@/lib/accountStorage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { projectInWorkspace, projectPathKey } from '@hapi/protocol'
import type { ApiClient } from '@/api/client'
import type { Machine, MachineDirectoryEntry } from '@/types/api'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'
import { WorkspaceLocationPicker } from '@/components/WorkspaceLocationPicker'

function FolderIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
    )
}

function GitIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <circle cx="12" cy="18" r="3" />
            <circle cx="6" cy="6" r="3" />
            <circle cx="18" cy="6" r="3" />
            <path d="M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" />
            <path d="M12 12v3" />
        </svg>
    )
}

function ChevronLeftIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <polyline points="15 18 9 12 15 6" />
        </svg>
    )
}

function RefreshIcon(props: { className?: string }) {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={props.className}>
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
        </svg>
    )
}

function HiddenFilesIcon({ visible }: { visible: boolean }) {
    return (
        <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
            <circle cx="12" cy="12" r="3" />
            {!visible && <path d="M3 3l18 18" />}
        </svg>
    )
}

function getMachineTitle(machine: Machine): string {
    if (machine.metadata?.displayName) return machine.metadata.displayName
    if (machine.metadata?.host) return machine.metadata.host
    return machine.id.slice(0, 8)
}

function getMachineRootsSummary(machine: Machine): string {
    const roots = machine.metadata?.workspaceRoots ?? []
    if (roots.length === 0) return ''
    if (roots.length === 1) return roots[0]
    return `${roots[0]} (+${roots.length - 1})`
}

function isWindowsStylePath(path: string): boolean {
    return /^[A-Za-z]:[\\/]/.test(path) || path.includes('\\')
}

function getPathSeparator(path: string): '/' | '\\' {
    return isWindowsStylePath(path) ? '\\' : '/'
}

function normalizePathForComparison(path: string): string {
    const unc = /^[\\/]{2}[^\\/]/.test(path)
    const normalized = (unc ? '/' : '') + path.replace(/[\\/]+/g, '/')
    if (/^[A-Za-z]:\/$/.test(normalized) || normalized === '/') {
        return normalized
    }
    if (/^[A-Za-z]:$/.test(normalized)) {
        return `${normalized}/`
    }
    return normalized.replace(/\/+$/, '')
}

function denormalizePath(path: string, sample: string): string {
    return getPathSeparator(sample) === '\\'
        ? path.replace(/\//g, '\\')
        : path
}

function joinPath(base: string, name: string): string {
    const normalizedBase = normalizePathForComparison(base)
    const joined = normalizedBase === '/' || /^[A-Za-z]:\/$/.test(normalizedBase)
        ? `${normalizedBase}${name}`
        : `${normalizedBase}/${name}`
    return denormalizePath(joined, base)
}

function parentPath(path: string): string {
    const normalizedPath = normalizePathForComparison(path)
    if (normalizedPath === '/' || /^[A-Za-z]:\/$/.test(normalizedPath)) {
        return denormalizePath(normalizedPath, path)
    }

    const idx = normalizedPath.lastIndexOf('/')
    const parent = idx <= 0 ? '/' : normalizedPath.slice(0, idx)
    const resolvedParent = /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent
    return denormalizePath(resolvedParent, path)
}

function buildBreadcrumbs(currentPath: string, root: string): { label: string; path: string }[] {
    const normalizedRoot = normalizePathForComparison(root)
    const normalizedCurrent = normalizePathForComparison(currentPath)
    const rootLabel = (() => {
        if (normalizedRoot === '/') return '/'
        if (/^[A-Za-z]:\/$/.test(normalizedRoot)) return normalizedRoot.slice(0, 2)
        return normalizedRoot.split('/').pop() || normalizedRoot
    })()
    const relative = normalizedCurrent.slice(normalizedRoot.length).replace(/^\/+/, '')
    const crumbs: { label: string; path: string }[] = [{
        label: rootLabel,
        path: denormalizePath(normalizedRoot, root)
    }]
    if (!relative) return crumbs
    const parts = relative.split('/').filter(Boolean)
    let acc = normalizedRoot
    for (const part of parts) {
        acc = acc === '/' || /^[A-Za-z]:\/$/.test(acc)
            ? `${acc}${part}`
            : `${acc}/${part}`
        crumbs.push({ label: part, path: denormalizePath(acc, root) })
    }
    return crumbs
}

const SHOW_HIDDEN_STORAGE_KEY = 'hapi:workspaceBrowserShowHidden'

function readShowHidden(): boolean {
    try {
        return accountStorage(localStorage).getItem(SHOW_HIDDEN_STORAGE_KEY) === '1'
    } catch {
        return false
    }
}

export function WorkspaceBrowser(props: {
    api: ApiClient
    machines: Machine[]
    machinesLoading: boolean
    onStartSession: (machineId: string, directory: string) => void
    initialMachineId?: string
    hasWorkspaceDock?: boolean
    choosingDirectory?: boolean
}) {
    const { t } = useTranslation()
    const { api, machines, machinesLoading, initialMachineId } = props
    const queryClient = useQueryClient()

    const [machineId, setMachineId] = useState<string | null>(initialMachineId ?? null)
    const [rootSelection, setRootSelection] = useState<{ machineId: string; root: string } | null>(null)
    const [listing, setListing] = useState<{
        machineId: string
        root: string
        path: string
        entries: MachineDirectoryEntry[]
    } | null>(null)
    const directoryRequest = useRef(0)
    const [isLoading, setIsLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [showHidden, setShowHidden] = useState<boolean>(readShowHidden)

    useEffect(() => {
        if (machines.length === 0) {
            if (machineId !== null) setMachineId(null)
            return
        }
        if (machineId && machines.find(m => m.id === machineId)) return
        // Honor an explicit initial machine before falling back to the
        // last-used or first-available machine.
        if (initialMachineId && machines.find(m => m.id === initialMachineId)) {
            setMachineId(initialMachineId)
            return
        }
        try {
            const lastUsed = accountStorage(localStorage).getItem('hapi:lastMachineId')
            const found = lastUsed ? machines.find(m => m.id === lastUsed) : null
            setMachineId(found ? found.id : machines[0].id)
        } catch {
            setMachineId(machines[0].id)
        }
    }, [machines, machineId, initialMachineId])

    const selectedMachine = useMemo(
        () => machineId ? machines.find(m => m.id === machineId) ?? null : null,
        [machineId, machines]
    )
    const workspaceRoots = useMemo(
        () => selectedMachine?.metadata?.workspaceRoots ?? [],
        [selectedMachine?.metadata?.workspaceRoots]
    )

    const selectedRoot = rootSelection && rootSelection.machineId === machineId && workspaceRoots.includes(rootSelection.root)
        ? rootSelection.root
        : workspaceRoots[0] ?? null
    // A response from a removed root or another machine cannot restore its listing.
    const currentListing = listing && listing.machineId === machineId && listing.root === selectedRoot ? listing : null
    const currentPath = currentListing?.path ?? null
    const entries = currentListing?.entries

    const loadDirectory = useCallback(async (path: string, includeHiddenOverride?: boolean) => {
        if (!machineId || !selectedRoot || !projectInWorkspace(path, [selectedRoot])) return
        const request = ++directoryRequest.current
        setIsLoading(true)
        setError(null)
        try {
            const result = await api.listMachineDirectory(machineId, path, { includeHidden: includeHiddenOverride ?? showHidden })
            if (request !== directoryRequest.current) return
            if (result.success && result.entries) {
                setListing({ machineId, root: selectedRoot, path, entries: result.entries })
            } else {
                setError(result.error ?? 'Failed to list directory')
                // CLI may have just pushed new metadata (e.g. workspaceRoots)
                // that we haven't picked up yet — refetch so the UI can
                // transition out of the no-root state if applicable.
                void queryClient.invalidateQueries({ queryKey: queryKeys.machines })
            }
        } catch (e) {
            if (request !== directoryRequest.current) return
            setError(e instanceof Error ? e.message : 'Failed to list directory')
            void queryClient.invalidateQueries({ queryKey: queryKeys.machines })
        } finally {
            if (request === directoryRequest.current) setIsLoading(false)
        }
    }, [api, machineId, selectedRoot, queryClient, showHidden])

    useEffect(() => {
        if (selectedRoot && !currentPath) void loadDirectory(selectedRoot)
    }, [selectedRoot, currentPath, loadDirectory])

    const handleEntryClick = useCallback((entry: MachineDirectoryEntry) => {
        if (entry.type !== 'directory' || !currentPath) return
        void loadDirectory(joinPath(currentPath, entry.name))
    }, [currentPath, loadDirectory])

    const handleGoUp = useCallback(() => {
        if (!currentPath || !selectedRoot) return
        if (projectPathKey(currentPath) === projectPathKey(selectedRoot)) return
        const parent = parentPath(currentPath)
        if (!projectInWorkspace(parent, [selectedRoot])) return
        void loadDirectory(parent)
    }, [currentPath, selectedRoot, loadDirectory])

    const handleRefresh = useCallback(() => {
        if (currentPath) void loadDirectory(currentPath)
    }, [currentPath, loadDirectory])

    const handleToggleHidden = useCallback(() => {
        const next = !showHidden
        setShowHidden(next)
        try {
            accountStorage(localStorage).setItem(SHOW_HIDDEN_STORAGE_KEY, next ? '1' : '0')
        } catch {
        }
        if (currentPath) void loadDirectory(currentPath, next)
    }, [showHidden, currentPath, loadDirectory])

    const handleStartSession = useCallback(() => {
        if (!machineId || !currentPath) return
        props.onStartSession(machineId, currentPath)
    }, [machineId, currentPath, props])

    const breadcrumbs = useMemo(() => {
        if (!currentPath || !selectedRoot) return []
        return buildBreadcrumbs(currentPath, selectedRoot)
    }, [currentPath, selectedRoot])

    const pathScroller = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const path = pathScroller.current
        if (path) path.scrollLeft = path.scrollWidth
    }, [currentPath])

    const directories = useMemo(() => entries?.filter(e => e.type === 'directory') ?? [], [entries])
    const atRoot = !!(currentPath && selectedRoot && projectPathKey(currentPath) === projectPathKey(selectedRoot))

    const startSessionButton = (
        <Button
            type="button"
            onClick={handleStartSession}
            disabled={!machineId || !currentPath}
            title={currentPath ?? undefined}
            className="h-auto min-h-[max(44px,2.75rem)] max-w-1/2 shrink-0 whitespace-normal py-1.5 [overflow-wrap:anywhere]"
        >
            {t(props.choosingDirectory ? 'browse.chooseDirectory' : 'browse.startSession')}
        </Button>
    )

    const machineSelector = (
        <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 max-w-sm flex-1">
                <WorkspaceLocationPicker
                    inToolbar={props.hasWorkspaceDock}
                    label={t('sessions.dock.machines')}
                    value={machineId}
                    onChange={setMachineId}
                    icon={<MachineIcon className="size-4" />}
                    options={machines.map(machine => ({
                        value: machine.id, label: getMachineTitle(machine), description: getMachineRootsSummary(machine),
                    }))}
                    detail={workspaceRoots.length === 1 ? workspaceRoots[0] : undefined}
                    disabled={machinesLoading}
                    placeholder={machinesLoading ? t('loading') : t('misc.noMachines')}
                />
            </div>
            {props.hasWorkspaceDock && currentPath ? startSessionButton : null}
        </div>
    )

    // No machines connected
    if (machines.length === 0 && !machinesLoading) {
        return (
            <div className="flex flex-col h-full">
                <div className="workspace-browser-tools mx-auto w-full max-w-content px-4 pt-2 pb-1 border-b border-[var(--app-divider)]">{machineSelector}</div>
                <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
                    <div className="text-sm text-[var(--app-hint)]">{t('browse.noMachinesConnected')}</div>
                </div>
            </div>
        )
    }

    if (selectedMachine && workspaceRoots.length === 0) {
        const restricted = selectedMachine.metadata?.workspaceRootsRestricted
        return (
            <div className="flex flex-col h-full">
                <div className="workspace-browser-tools mx-auto w-full max-w-content px-4 pt-2 pb-1 border-b border-[var(--app-divider)]">{machineSelector}</div>
                <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
                    <div className="text-sm text-[var(--app-fg)] font-medium">
                        {t(restricted ? 'browse.noAuthorizedRootTitle' : 'browse.noRootTitle')}
                    </div>
                    <div className="max-w-md text-sm text-[var(--app-hint)]">
                        {t(restricted ? 'browse.noAuthorizedRootHint' : 'browse.noRootHint')}
                    </div>
                    {!restricted && (
                        <>
                            <code className="px-3 py-1.5 text-xs rounded bg-[var(--app-subtle-bg)] text-[var(--app-fg)]">
                                hapi runner start --workspace-root /path/a --workspace-root /path/b
                            </code>
                            <div className="text-xs text-[var(--app-hint)] mt-2">{t('browse.noRootFooter')}</div>
                        </>
                    )}
                </div>
            </div>
        )
    }

    return (
        <div className="flex flex-col h-full">
            <div className="workspace-browser-tools mx-auto w-full max-w-content px-4 pt-2 pb-1 border-b border-[var(--app-divider)]">
                {machineSelector}

                {workspaceRoots.length > 1 && (
                    <div className="mt-2 max-w-sm">
                        <WorkspaceLocationPicker
                            inToolbar={props.hasWorkspaceDock}
                            label={t('newSession.directory')}
                            value={selectedRoot}
                            onChange={root => setRootSelection(machineId ? { machineId, root } : null)}
                            icon={<FolderIcon className="size-4" />}
                            options={workspaceRoots.map(root => ({ value: root, label: root }))}
                        />
                    </div>
                )}

                {currentPath && (
                    <div className="-ms-2 mt-2 mb-1 flex items-center text-[0.8125rem]">
                        <ControlButton
                            type="button"
                            onClick={handleGoUp}
                            disabled={atRoot}
                            className="glass-tap grid size-11 min-h-[44px] min-w-[44px] shrink-0 place-items-center rounded-full text-[var(--app-icon-fg)] disabled:opacity-30"
                            aria-label={t('browse.goUp')}
                            title={t('browse.goUp')}
                        >
                            <ChevronLeftIcon className="size-5" />
                        </ControlButton>
                        <div ref={pathScroller} className="flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none]">
                            {breadcrumbs.map((crumb, i) => (
                                <span key={crumb.path} className="flex shrink-0 items-center gap-1">
                                    {i > 0 && <span aria-hidden="true" className="text-[var(--app-hint)]">/</span>}
                                    <ControlButton
                                        type="button"
                                        onClick={() => void loadDirectory(crumb.path)}
                                        aria-current={i === breadcrumbs.length - 1 ? 'location' : undefined}
                                        className="glass-tap min-h-[44px] min-w-[44px] rounded-full px-1 text-[var(--app-hint)] hover:underline aria-[current=location]:font-medium aria-[current=location]:text-[var(--app-fg)]"
                                    >
                                        {crumb.label}
                                    </ControlButton>
                                </span>
                            ))}
                        </div>
                        <GlassButtonGroup material="clear" className="workspace-clear-group ms-2" aria-label={t('browse.title')}>
                            <GlassButtonGroupItem
                                type="button"
                                onClick={handleToggleHidden}
                                aria-pressed={showHidden}
                                aria-label={t('browse.showHidden')}
                                title={t('browse.showHidden')}
                                disabled={isLoading}
                                className="text-[var(--app-icon-fg)] aria-pressed:text-[var(--app-accent)] aria-pressed:bg-[var(--app-selection-tint)] disabled:opacity-50"
                            >
                                <HiddenFilesIcon visible={showHidden} />
                            </GlassButtonGroupItem>
                            <GlassButtonGroupItem
                                type="button"
                                onClick={handleRefresh}
                                disabled={isLoading}
                                className="text-[var(--app-icon-fg)] disabled:opacity-50"
                                title={t('browse.refresh')}
                                aria-label={t('browse.refresh')}
                            >
                                <RefreshIcon className={`size-[18px] ${isLoading ? 'motion-safe:animate-spin' : ''}`} />
                            </GlassButtonGroupItem>
                        </GlassButtonGroup>
                    </div>
                )}
            </div>

            {error && (
                <div className="px-3 py-2 text-sm text-[var(--app-badge-error-text)]">{error}</div>
            )}

            <div className="min-h-0 flex-1 app-scroll-y">
                {isLoading && !entries?.length ? (
                    <div className="flex items-center justify-center py-8 text-sm text-[var(--app-hint)]">{t('loading')}</div>
                ) : directories.length === 0 ? (
                    <div className="flex items-center justify-center py-8 text-sm text-[var(--app-hint)]">{t('browse.empty')}</div>
                ) : (
                    <div className="mx-auto flex w-full max-w-content flex-col px-2 py-1">
                        {directories.map(entry => (
                            <ControlButton
                                key={entry.name}
                                type="button"
                                onClick={() => handleEntryClick(entry)}
                                className="glass-row flex min-h-[max(44px,3rem)] items-center gap-3 rounded-2xl px-2 py-2 text-left hover:bg-[var(--app-secondary-bg)] active:bg-[var(--app-subtle-bg)] transition-colors w-full"
                            >
                                <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full bg-[var(--app-dialog-bg)] text-[var(--app-icon-fg)] ring-1 ring-[var(--app-border)]">
                                    {entry.isGitRepo ? <GitIcon className="size-[18px]" /> : <FolderIcon className="size-[18px]" />}
                                </span>
                                <span className="flex-1 text-[0.9375rem] text-[var(--app-fg)] truncate">{entry.name}</span>
                                {entry.isGitRepo && <span className="sr-only">Git</span>}
                                <ChevronLeftIcon className="size-3.5 shrink-0 rotate-180 text-[var(--app-hint)] opacity-60" />
                            </ControlButton>
                        ))}
                    </div>
                )}
            </div>

            {!props.hasWorkspaceDock && currentPath && (
                <div className="shrink-0 px-3 py-2 border-t border-[var(--app-divider)]">
                    <div className="flex items-center gap-2">
                        <div className="flex-1 text-xs text-[var(--app-hint)] truncate" title={currentPath}>
                            {currentPath}
                        </div>
                        {startSessionButton}
                    </div>
                </div>
            )}
        </div>
    )
}
