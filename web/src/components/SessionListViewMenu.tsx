import { ControlButton } from '@/components/ui/glass-controls'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode, type RefObject } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { cn } from '@/lib/utils'
import { GlassTabs } from '@/components/liquid-glass/glass-tabs'
import '@/components/ui/glass-segments.css'
import { CheckIcon, RewindIcon } from '@/components/icons'
import { useFue } from '@/lib/use-fue'
import { FueCallout, FueDot } from '@/components/Fue'
import {
    getMachineFilterMenuClampStyle,
    MachineFilterMenuRow,
    getCenteredFilterMenuLeft,
    type MachineFilterItem,
    type MachineFilterMenuAnchor
} from '@/components/MachineFilterBar'
import { MachinePresence } from '@/components/MachinePresence'
import { SessionDateFilterMenuRow, SessionDateRangePicker } from '@/components/SessionDateFilter'
import {
    isDefaultSessionListView,
    type SessionListLayout,
    type SessionListSort,
    type SessionListStatus,
    type SessionListView
} from '@/hooks/useSessionListView'

function SortFilterIcon(props: { className?: string }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={props.className}
        >
            <path d="M3 6h13" />
            <path d="M3 12h9" />
            <path d="M3 18h5" />
            <path d="m17 15 3 3 3-3" />
            <path d="M20 18V6" />
        </svg>
    )
}

const LAYOUT_OPTIONS: Array<{ value: SessionListLayout; labelKey: string }> = [
    { value: 'recent', labelKey: 'sessions.view.layout.recent' },
    { value: 'projects', labelKey: 'sessions.view.layout.projects' }
]

const SORT_OPTIONS: Array<{ value: SessionListSort; labelKey: string }> = [
    { value: 'codex', labelKey: 'sessions.view.sort.codex' },
    { value: 'last-message', labelKey: 'sessions.view.sort.lastMessage' },
    { value: 'created', labelKey: 'sessions.view.sort.created' }
]

const STATUS_OPTIONS: Array<{ value: SessionListStatus; labelKey: string }> = [
    { value: 'all', labelKey: 'sessions.view.status.all' },
    { value: 'active', labelKey: 'sessions.view.status.active' },
    { value: 'archived', labelKey: 'sessions.view.status.archived' }
]

const ITEM_SELECTOR = '[role="menuitemradio"], [role="menuitemcheckbox"], [role="menuitem"]'

function MenuRow(props: {
    role: 'menuitemradio' | 'menuitemcheckbox' | 'menuitem'
    label: string
    checked?: boolean
    onSelect: () => void
}) {
    return (
        <ControlButton
            type="button"
            role={props.role}
            aria-checked={props.role === 'menuitem' ? undefined : Boolean(props.checked)}
            onClick={props.onSelect}
            className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                'hover:bg-[var(--app-subtle-bg)] focus-visible:bg-[var(--app-subtle-bg)] focus-visible:outline-none',
                props.checked ? 'text-[var(--app-link)]' : 'text-[var(--app-fg)]'
            )}
        >
            <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                {props.checked ? <CheckIcon className="h-4 w-4" /> : null}
            </span>
            <span className="min-w-0 flex-1 truncate">{props.label}</span>
        </ControlButton>
    )
}

function SectionLabel(props: { children: string }) {
    return (
        <div className="px-3 pb-1 pt-2 text-xs font-semibold text-[var(--app-hint)]">
            {props.children}
        </div>
    )
}

export type SessionListViewOptions = {
    hasDesktop?: boolean
    hasCodexWorktrees?: boolean
    view: SessionListView
    onChange: (patch: Partial<SessionListView>) => void
    onReset: () => void
    scratchlistOnly?: boolean
    onScratchlistChange?: (value: boolean) => void
    activeOnly?: boolean
    onActiveChange?: (value: boolean) => void
    workingOnly?: boolean
    onWorkingChange?: (value: boolean) => void
    customStart?: string
    customEnd?: string
    sessionActivityDates?: ReadonlySet<string>
    onDateRangeChange?: (start: string, end: string) => void
    machines?: MachineFilterItem[]
    machineFilter?: string | null
    onMachineChange?: (id: string | null) => void
    totalCount?: number
}

export function isCustomizedView(props: SessionListViewOptions): boolean {
    return !isDefaultSessionListView(props.view, props.hasDesktop)
        || Boolean(props.scratchlistOnly || props.activeOnly || props.workingOnly || props.customStart || props.customEnd || props.machineFilter)
}

// Keep the selection in the same store as the panel. Layout, grouping and
// sort change presentation only and must survive clearing an empty result.
export function ActiveSessionFilters({ query, onClearSearch, ...props }: SessionListViewOptions & {
    query: string
    onClearSearch: () => void
}) {
    const { t } = useTranslation()
    const { view, onChange } = props
    const filters: { key: string; label: string; remove: () => void }[] = []
    const machine = props.machines?.find(item => item.id === props.machineFilter)
    const status = STATUS_OPTIONS.find(item => item.value === view.status)
    if (query.trim()) filters.push({ key: 'query', label: query.trim(), remove: onClearSearch })
    if (machine) filters.push({ key: 'machine', label: machine.label, remove: () => props.onMachineChange?.(null) })
    if (status && status.value !== 'all') filters.push({ key: 'status', label: t(status.labelKey), remove: () => onChange({ status: 'all' }) })
    if (view.unreadOnly) filters.push({ key: 'unread', label: t('sessions.view.unreadOnly'), remove: () => onChange({ unreadOnly: false }) })
    if (props.workingOnly) filters.push({ key: 'working', label: t('sessions.view.working'), remove: () => props.onWorkingChange?.(false) })
    if (props.activeOnly) filters.push({ key: 'active', label: t('sessions.view.activeOnly'), remove: () => props.onActiveChange?.(false) })
    if (props.scratchlistOnly) filters.push({ key: 'draft', label: t('sessions.filter.scratchlist'), remove: () => props.onScratchlistChange?.(false) })
    if (props.customStart || props.customEnd) filters.push({
        key: 'date',
        label: [...new Set([props.customStart, props.customEnd].filter(Boolean))].join(' – '),
        remove: () => props.onDateRangeChange?.('', ''),
    })
    if (view.showCodexWorktrees && props.hasCodexWorktrees) filters.push({
        key: 'worktrees', label: t('sessions.view.showCodexWorktrees'), remove: () => onChange({ showCodexWorktrees: false }),
    })
    if (!filters.length) return null
    return (
        <div className="active-session-filters" role="group" aria-label={t('sessions.filter.applied')}>
            {filters.map(({ key, label, remove }) => (
                <ControlButton key={key} type="button" title={label} onClick={remove}
                    aria-label={t('sessions.filter.remove', { label })}>
                    <span className="truncate">{label}</span>
                    <svg aria-hidden="true" className="shrink-0" width="12" height="12" viewBox="0 0 12 12"
                        fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                        <path d="m3 3 6 6m0-6L3 9" />
                    </svg>
                </ControlButton>
            ))}
        </div>
    )
}

function getSortOptions({ view, hasDesktop }: SessionListViewOptions) {
    return SORT_OPTIONS.filter(option => option.value !== 'codex' || hasDesktop || view.sort === 'codex')
}

function FilterChip(props: ComponentPropsWithRef<'button'>) {
    return <ControlButton type="button" className="session-dock-filter-chip" {...props} />
}

function FilterSection({ id, open, children }: { id?: string; open: boolean; children: ReactNode }) {
    return (
        <div id={id} className="collapsible-panel" data-open={open || undefined} aria-hidden={!open || undefined} inert={!open}>
            <div className="collapsible-inner min-h-0">{children}</div>
        </div>
    )
}

type FilterCategory = 'display' | 'machines' | 'sort'

export function SessionListDockSearchPanel(props: SessionListViewOptions & {
    id: string
    search: ReactNode
    matchingCount?: number
    markAllReadLabel?: string
    onMarkAllRead?: () => void
    onClose: () => void
}) {
    const { t } = useTranslation()
    const [category, setCategory] = useState<FilterCategory>('display')
    const [showMore, setShowMore] = useState(false)
    const [datePickerOpen, setDatePickerOpen] = useState(false)
    const panelRef = useRef<HTMLElement>(null)
    const bodyRef = useRef<HTMLDivElement>(null)
    const dateButtonRef = useRef<HTMLButtonElement>(null)
    const moreId = useId()
    const display = category === 'display' || (category === 'machines' && !props.machines)
    const start = props.customStart ?? ''
    const end = props.customEnd ?? ''
    const dateRange = start === end ? start : [start, end].filter(Boolean).join(' – ')
    const hasDateRange = Boolean(start && end)
    const moreCount = [hasDateRange, props.activeOnly, props.scratchlistOnly, props.hasCodexWorktrees && props.view.showCodexWorktrees].filter(Boolean).length
    const closeDatePicker = useCallback(() => {
        setDatePickerOpen(false)
        dateButtonRef.current?.focus()
    }, [])

    useEffect(() => {
        const panel = panelRef.current
        if (panel && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true })
    }, [])

    function selectCategory(next: FilterCategory) {
        setCategory(next)
        setDatePickerOpen(false)
        if (bodyRef.current) bodyRef.current.scrollTop = 0
    }

    return (
        <section
            ref={panelRef}
            className="session-dock-search-panel glass-surface"
            id={props.id}
            aria-label={t('sessions.dock.searchAndFilter')}
            tabIndex={-1}
            onKeyDown={event => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.stopPropagation()
                if (datePickerOpen) closeDatePicker()
                else props.onClose()
            }}
        >
            <div className="session-dock-filter-card">
                <div className="shrink-0">{props.search}</div>
                <div className="session-dock-filter-body app-scroll-y" ref={bodyRef}>
                    <GlassTabs<FilterCategory>
                        aria-label={t('sessions.dock.filter')}
                        value={display ? 'display' : category}
                        onValueChange={selectCategory}
                        options={[
                            { value: 'display', label: t('sessions.view.status') },
                            ...(props.machines ? [{ value: 'machines' as const, label: t('sessions.dock.machines') }] : []),
                            { value: 'sort', label: t('sessions.dock.sort') }
                        ]}
                        size="lg"
                        className="app-glass-segments session-dock-filter-tabs"
                        highlightClassName="app-glass-selection"
                    />
                    <FilterSection open={display}>
                        <div className="session-dock-filter-options session-dock-filter-primary" role="group" aria-label={t('sessions.view.status')}>
                            {STATUS_OPTIONS.map(option => (
                                <FilterChip key={option.value} aria-pressed={props.view.status === option.value} onClick={() => props.onChange({ status: option.value })}>
                                    {t(option.labelKey)}
                                </FilterChip>
                            ))}
                        </div>
                        <div className="session-dock-filter-options session-dock-filter-primary">
                            <FilterChip aria-pressed={props.view.unreadOnly} onClick={() => props.onChange({ unreadOnly: !props.view.unreadOnly })}>
                                {t('sessions.view.unreadOnly')}
                            </FilterChip>
                            {props.onWorkingChange && (
                                <FilterChip aria-pressed={Boolean(props.workingOnly)} onClick={() => props.onWorkingChange?.(!props.workingOnly)}>
                                    {t('sessions.view.working')}
                                </FilterChip>
                            )}
                            <FilterChip
                                aria-expanded={showMore}
                                aria-controls={moreId}
                                data-selected={moreCount > 0 || undefined}
                                onClick={() => {
                                    setShowMore(value => !value)
                                    setDatePickerOpen(false)
                                }}
                            >
                                {t('sessions.dock.more')}
                                {moreCount > 0 && <span className="session-dock-filter-count">{moreCount}</span>}
                            </FilterChip>
                        </div>
                        <FilterSection id={moreId} open={showMore}>
                            <div className="session-dock-filter-options">
                                {props.onActiveChange && (
                                    <FilterChip aria-pressed={Boolean(props.activeOnly)} onClick={() => props.onActiveChange?.(!props.activeOnly)}>
                                        {t('sessions.view.activeOnly')}
                                    </FilterChip>
                                )}
                                {props.onDateRangeChange && (
                                    <FilterChip ref={dateButtonRef} data-selected={hasDateRange || undefined} aria-haspopup="dialog"
                                        aria-expanded={datePickerOpen} onClick={() => setDatePickerOpen(value => !value)}>
                                        {t('sessions.filter.date')}{dateRange && ' ' + dateRange}
                                    </FilterChip>
                                )}
                                {props.onScratchlistChange && (
                                    <FilterChip aria-pressed={Boolean(props.scratchlistOnly)} onClick={() => props.onScratchlistChange?.(!props.scratchlistOnly)}>
                                        {t('sessions.filter.scratchlist')}
                                    </FilterChip>
                                )}
                                {props.hasCodexWorktrees && (
                                    <FilterChip aria-pressed={props.view.showCodexWorktrees} onClick={() => props.onChange({ showCodexWorktrees: !props.view.showCodexWorktrees })}>
                                        {t('sessions.view.showCodexWorktrees')}
                                    </FilterChip>
                                )}
                            </div>
                            {datePickerOpen && props.onDateRangeChange && (
                                <SessionDateRangePicker
                                    inline
                                    align="left"
                                    start={start}
                                    end={end}
                                    sessionActivityDates={props.sessionActivityDates ?? new Set()}
                                    onChange={props.onDateRangeChange}
                                    onClear={() => props.onDateRangeChange?.('', '')}
                                    onClose={closeDatePicker}
                                />
                            )}
                            {props.markAllReadLabel && props.onMarkAllRead && (
                                <FilterChip onClick={props.onMarkAllRead}>{props.markAllReadLabel}</FilterChip>
                            )}
                        </FilterSection>
                    </FilterSection>
                    {props.machines && (
                        <FilterSection open={category === 'machines'}>
                            <div className="session-dock-filter-options" role="group" aria-label={t('sessions.machineFilter.label')}>
                                <FilterChip aria-pressed={props.machineFilter === null} onClick={() => props.onMachineChange?.(null)}>
                                    {t('sessions.dock.allMachines')}
                                </FilterChip>
                                {props.machines.map(machine => (
                                    <FilterChip key={machine.id} aria-label={machine.label} aria-pressed={props.machineFilter === machine.id}
                                        aria-description={machine.active === undefined ? undefined : t(machine.active ? 'sessions.activity.hostOnline' : 'sessions.activity.hostOffline')}
                                        onClick={() => props.onMachineChange?.(machine.id)}>
                                        <span className="truncate">{machine.label}</span>
                                        <MachinePresence active={machine.active} />
                                    </FilterChip>
                                ))}
                            </div>
                        </FilterSection>
                    )}
                    <FilterSection open={category === 'sort'}>
                        <div className="session-dock-filter-options session-dock-filter-primary" role="group" aria-label={t('sessions.view.layout')}>
                            {LAYOUT_OPTIONS.map(option => (
                                <FilterChip key={option.value} aria-pressed={props.view.layout === option.value} onClick={() => props.onChange({ layout: option.value })}>
                                    {t(option.labelKey)}
                                </FilterChip>
                            ))}
                        </div>
                        <div className="session-dock-filter-options" role="group" aria-label={t('sessions.view.sort')}>
                            {getSortOptions(props).map(option => (
                                <FilterChip key={option.value} aria-pressed={props.view.sort === option.value} onClick={() => props.onChange({ sort: option.value })}>
                                    {t(option.labelKey)}
                                </FilterChip>
                            ))}
                            {props.view.sort !== 'codex' && (
                                <FilterChip aria-pressed={props.view.activeFirst} onClick={() => props.onChange({ activeFirst: !props.view.activeFirst })}>
                                    {t('sessions.view.activeFirst')}
                                </FilterChip>
                            )}
                        </div>
                    </FilterSection>
                </div>
                <div className="session-dock-filter-actions">
                    <output className="session-dock-match-count glass-capsule" aria-live="polite">
                        {props.matchingCount !== undefined && t('sessions.dock.matchCount', { count: props.matchingCount })}
                    </output>
                    {isCustomizedView(props) && (
                        <ControlButton
                            type="button"
                            className="session-dock-filter-reset"
                            aria-label={t('sessions.view.reset')}
                            title={t('sessions.view.reset')}
                            onClick={props.onReset}
                        >
                            <RewindIcon className="h-5 w-5" />
                        </ControlButton>
                    )}
                </div>
            </div>
        </section>
    )
}

/** Sort and filter popover in the session list toolbar. */
export function SessionListViewMenu(props: SessionListViewOptions & {
    datePickerCenterRef?: RefObject<HTMLElement | null>
}) {
    const { t } = useTranslation()
    const [open, setOpen] = useState(false)
    const [datePickerOpen, setDatePickerOpen] = useState(false)
    const dateFilterButtonRef = useRef<HTMLButtonElement>(null)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const wrapperRef = useRef<HTMLDivElement>(null)
    const menuRef = useRef<HTMLDivElement>(null)
    const [anchor, setAnchor] = useState<MachineFilterMenuAnchor | null>(null)
    const [menuLeft, setMenuLeft] = useState<number | null>(null)
    const customized = isCustomizedView(props)
    const closeDatePicker = useCallback(() => {
        setDatePickerOpen(false)
        dateFilterButtonRef.current?.focus()
    }, [])
    const fue = useFue('session-list-view-menu')

    const close = useCallback(() => {
        setOpen(false)
        setDatePickerOpen(false)
        triggerRef.current?.focus()
    }, [])

    const updateMenuPosition = useCallback(() => {
        const wrapper = wrapperRef.current
        const menu = menuRef.current
        if (!wrapper || !menu) return
        const rect = wrapper.getBoundingClientRect()
        setAnchor({ left: rect.left, right: rect.right, bottom: rect.bottom })
        setMenuLeft(getCenteredFilterMenuLeft(rect, menu.getBoundingClientRect().width, window.innerWidth))
    }, [])

    useLayoutEffect(() => {
        if (!open) {
            setAnchor(null)
            setMenuLeft(null)
            return
        }
        updateMenuPosition()
        const frame = window.requestAnimationFrame(updateMenuPosition)
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateMenuPosition)
        if (menuRef.current) observer?.observe(menuRef.current)
        if (wrapperRef.current) observer?.observe(wrapperRef.current)
        window.addEventListener('resize', updateMenuPosition)
        window.addEventListener('scroll', updateMenuPosition, true)
        return () => {
            window.cancelAnimationFrame(frame)
            observer?.disconnect()
            window.removeEventListener('resize', updateMenuPosition)
            window.removeEventListener('scroll', updateMenuPosition, true)
        }
    }, [open, updateMenuPosition])

    useEffect(() => {
        if (!open || datePickerOpen) return
        const frame = window.requestAnimationFrame(() => {
            if (!menuRef.current?.contains(document.activeElement)) {
                menuRef.current?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus()
            }
        })
        const handleKeyDown = (event: KeyboardEvent) => {
            if (datePickerOpen) return
            if (event.key === 'Escape') {
                event.preventDefault()
                close()
                return
            }
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? [])
            if (items.length === 0) return
            event.preventDefault()
            const delta = event.key === 'ArrowDown' ? 1 : -1
            const currentIndex = items.indexOf(document.activeElement as HTMLElement)
            const nextIndex = currentIndex === -1
                ? (delta === 1 ? 0 : items.length - 1)
                : (currentIndex + delta + items.length) % items.length
            items[nextIndex]?.focus()
        }
        document.addEventListener('keydown', handleKeyDown)
        return () => {
            window.cancelAnimationFrame(frame)
            document.removeEventListener('keydown', handleKeyDown)
        }
    }, [open, close, datePickerOpen])

    const label = t('sessions.view.label')
    const datePicker = open && datePickerOpen && props.onDateRangeChange ? (
        <SessionDateRangePicker
            start={props.customStart ?? ''}
            end={props.customEnd ?? ''}
            sessionActivityDates={props.sessionActivityDates ?? new Set()}
            onChange={props.onDateRangeChange}
            onClear={() => {
                props.onDateRangeChange?.('', '')
                dateFilterButtonRef.current?.focus()
            }}
            onClose={closeDatePicker}
            align="right"
            anchorRef={dateFilterButtonRef}
            horizontalCenterRef={props.datePickerCenterRef}
        />
    ) : null
    const options = (
        <>
            <div role="group" aria-label={t('sessions.view.layout')}>
                <SectionLabel>{t('sessions.view.layout')}</SectionLabel>
                {LAYOUT_OPTIONS.map(option => (
                    <MenuRow
                        key={option.value}
                        role="menuitemradio"
                        label={t(option.labelKey)}
                        checked={props.view.layout === option.value}
                        onSelect={() => props.onChange({ layout: option.value })}
                    />
                ))}
            </div>
            <div className="mx-3 my-1 h-px bg-[var(--app-divider)]" />
            <div role="group" aria-label={t('sessions.view.sort')}>
                <SectionLabel>{t('sessions.view.sort')}</SectionLabel>
                {getSortOptions(props).map((option) => (
                    <MenuRow
                        key={option.value}
                        role="menuitemradio"
                        label={t(option.labelKey)}
                        checked={props.view.sort === option.value}
                        onSelect={() => props.onChange({ sort: option.value })}
                    />
                ))}
                {props.view.sort !== 'codex' && <MenuRow
                    role="menuitemcheckbox"
                    label={t('sessions.view.activeFirst')}
                    checked={props.view.activeFirst}
                    onSelect={() => props.onChange({ activeFirst: !props.view.activeFirst })}
                />}
            </div>
            <div className="mx-3 my-1 h-px bg-[var(--app-divider)]" />
            <div role="group" aria-label={t('sessions.view.status')}>
                <SectionLabel>{t('sessions.view.status')}</SectionLabel>
                {STATUS_OPTIONS.map((option) => (
                    <MenuRow
                        key={option.value}
                        role="menuitemradio"
                        label={t(option.labelKey)}
                        checked={props.view.status === option.value}
                        onSelect={() => props.onChange({ status: option.value })}
                    />
                ))}
                <MenuRow
                    role="menuitemcheckbox"
                    label={t('sessions.view.unreadOnly')}
                    checked={props.view.unreadOnly}
                    onSelect={() => props.onChange({ unreadOnly: !props.view.unreadOnly })}
                />
                {props.hasCodexWorktrees ? (
                    <MenuRow
                        role="menuitemcheckbox"
                        label={t('sessions.view.showCodexWorktrees')}
                        checked={props.view.showCodexWorktrees}
                        onSelect={() => props.onChange({ showCodexWorktrees: !props.view.showCodexWorktrees })}
                    />
                ) : null}
                {props.onDateRangeChange ? (
                    <SessionDateFilterMenuRow
                        start={props.customStart ?? ''}
                        end={props.customEnd ?? ''}
                        expanded={datePickerOpen}
                        buttonRef={dateFilterButtonRef}
                        onSelect={() => setDatePickerOpen(value => !value)}
                    />
                ) : null}
                {props.onActiveChange ? (
                    <MenuRow
                        role="menuitemcheckbox"
                        label={t('sessions.view.activeOnly')}
                        checked={props.activeOnly}
                        onSelect={() => props.onActiveChange?.(!props.activeOnly)}
                    />
                ) : null}
                {props.onWorkingChange ? (
                    <MenuRow
                        role="menuitemcheckbox"
                        label={t('sessions.view.working')}
                        checked={props.workingOnly}
                        onSelect={() => props.onWorkingChange?.(!props.workingOnly)}
                    />
                ) : null}
                {props.onScratchlistChange ? (
                    <MenuRow
                        role="menuitemcheckbox"
                        label={t('sessions.filter.scratchlist')}
                        checked={props.scratchlistOnly}
                        onSelect={() => props.onScratchlistChange?.(!props.scratchlistOnly)}
                    />
                ) : null}
            </div>
            {props.machines && props.onMachineChange ? (
                <div role="group" aria-label={t('sessions.machineFilter.label')}>
                    <div className="mx-3 my-1 h-px bg-[var(--app-divider)]" />
                    <SectionLabel>{t('sessions.machineFilter.label')}</SectionLabel>
                    {[{ id: null, label: t('sessions.machineFilter.all'), sessionCount: props.totalCount ?? 0, healthPresentation: null, active: undefined }, ...props.machines].map(machine => (
                        <MachineFilterMenuRow key={machine.id ?? 'all'}
                            label={machine.label}
                            active={machine.active}
                            count={machine.sessionCount}
                            selected={props.machineFilter === machine.id}
                            healthPresentation={machine.healthPresentation}
                            onSelect={() => props.onMachineChange?.(machine.id)} />
                    ))}
                </div>
            ) : null}
            {customized ? (
                <>
                    <div className="mx-3 my-1 h-px bg-[var(--app-divider)]" />
                    <MenuRow role="menuitem" label={t('sessions.view.reset')} onSelect={props.onReset} />
                </>
            ) : null}
        </>
    )

    return (
        <div ref={wrapperRef} className="relative shrink-0">
            <ControlButton
                ref={triggerRef}
                type="button"
                data-testid="session-list-view-button"
                onClick={() => {
                    fue.engage()
                    setOpen(value => !value)
                }}
                aria-label={label}
                title={label}
                aria-haspopup="menu"
                aria-expanded={open}
                className={cn(
                    'relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition-colors',
                    'hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-link)]',
                    customized ? 'text-[var(--app-link)]' : 'text-[var(--app-hint)] hover:text-[var(--app-fg)]'
                )}
            >
                <SortFilterIcon className="h-5 w-5" />
                {customized ? (
                    <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--app-link)]" aria-hidden="true" />
                ) : null}
                {!customized && fue.status !== 'acknowledged' ? (
                    <FueDot
                        pulsing={fue.status === 'unseen'}
                        ariaLabel={t('fue.newFeatureDot')}
                    />
                ) : null}
            </ControlButton>
            {fue.status === 'engaging' ? (
                <FueCallout
                    title={t('sessions.view.fueTitle')}
                    body={t('sessions.view.fueBody')}
                    onDismiss={fue.dismiss}
                    dismissLabel={t('fue.gotIt')}
                    closeAriaLabel={t('fue.closeAriaLabel')}
                    anchorRef={triggerRef}
                />
            ) : null}
            {open ? (
                <>
                    <button
                        type="button"
                        aria-label={t('button.close')}
                        tabIndex={-1}
                        className="fixed inset-0 z-20 cursor-default"
                        onClick={close}
                    />
                    <div
                        ref={menuRef}
                        role="menu"
                        aria-label={label}
                        style={{
                            ...(anchor ? getMachineFilterMenuClampStyle(anchor, { horizontal: 'center', maxHeightRem: null }) : {}),
                            left: menuLeft ?? '50%',
                            transform: menuLeft === null ? 'translateX(-50%)' : undefined
                        }}
                        className="glass-panel absolute top-full z-30 mt-1 w-max max-w-[calc(100vw-1rem)] overflow-x-hidden overflow-y-auto rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] p-1 shadow-xl"
                    >
                        {options}
                    </div>
                </>
            ) : null}
            {datePicker}
        </div>
    )
}
