import { useLocation, useNavigate, useRouter } from '@tanstack/react-router'
import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { GlassLayer, type GlassOptics } from '@/components/liquid-glass/glass-layer'
import { GlassLens } from '@/components/liquid-glass/glass-lens'
import { MessageIcon, PlusIcon, SearchIcon } from '@/components/icons'
import { SessionListActionButton } from '@/components/SessionListActionButton'
import { usePwaScrollEdges } from '@/hooks/usePwaScrollEdges'
import { useSessionListViewport } from '@/hooks/useSessionListViewport'
import { useTranslation } from '@/lib/use-translation'
import '@/components/ui/glass-segments.css'

type Destination = '/sessions' | '/sessions/new' | '/browse' | '/settings'

export function workspaceDestination(path: string): Destination | null {
    const pathname = path.replace(/\/$/, '')
    if (pathname.startsWith('/settings/')) return '/settings'
    switch (pathname) {
        case '/sessions':
        case '/sessions/new':
        case '/browse':
        case '/settings':
            return pathname
        default:
            return null
    }
}

declare module '@tanstack/react-router' {
    interface HistoryState {
        workspaceListIndex?: number
    }
}

const DOCK_OPTICS: GlassOptics = {
    // Frost the list under the labels and let the narrow bevel bend the rows in focus.
    frostEdge: 0.12,
    bendDepth: 1.15,
    dispersion: 0.06,
    saturation: 1.2,
    borderColor: '#fff',
    borderWidth: 0.75,
    borderAlpha: 0.48,
    outlineAlpha: 0.08,
    shadow: 0.85,
    dark: { tint: 0.68, borderAlpha: 0.15 },
}

const dockIconPoses: Record<Destination, [string, string]> = {
    '/sessions': ['translateY(-2px) rotate(-8deg) scale(1.14)', 'rotate(3deg) scale(.97)'],
    '/sessions/new': ['translateY(-1px) scale(1.18)', 'scale(.96)'],
    '/browse': ['translateY(-2px) rotate(-4deg) scale(1.1)', 'rotate(2deg) scale(.98)'],
    '/settings': ['rotate(28deg) scale(1.12)', 'rotate(-5deg) scale(.97)'],
}

function releaseDockIcon(button: HTMLButtonElement, path: Destination) {
    const glyph = button.querySelector('.session-dock-glyph')
    if (!glyph?.animate) return

    const id = 'dock-icon-release'
    for (const animation of glyph.getAnimations({ subtree: true })) {
        if (animation.id === id) animation.cancel()
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const [peak, rebound] = dockIconPoses[path]
    const duration = 360
    glyph.animate([
        { transform: 'scale(.88)', easing: 'cubic-bezier(.2,.75,.35,1)' },
        { transform: peak, offset: 0.42, easing: 'ease-in-out' },
        { transform: rebound, offset: 0.76, easing: 'ease-out' },
        { transform: 'none' },
    ], { id, duration })
    if (path === '/browse') {
        glyph.querySelector('[data-folder-front]')?.animate([
            { transform: 'scaleY(1)' },
            { transform: 'skewX(-8deg) scaleY(.64)', offset: .45 },
            { transform: 'scaleY(1.1)', offset: .8 },
            { transform: 'scaleY(1)' },
        ], { id, duration, easing: 'ease-in-out' })
    }
}

export const WorkspaceBackContext = createContext<((parent: string) => void) | null>(null)
const SearchPanelContext = createContext<{ host: HTMLElement; id: string; close: () => void } | null>(null)
export function useWorkspaceSearchPanel() {
    return useContext(SearchPanelContext)
}

export function WorkspaceDock({ enabled, children, browseIcon, settingsIcon }: {
    enabled: boolean
    children: ReactNode
    browseIcon: ReactNode
    settingsIcon: ReactNode
}) {
    const router = useRouter()
    const navigate = useNavigate()
    const { t } = useTranslation()
    const location = useLocation()
    const destination = enabled ? workspaceDestination(location.pathname) : null
    const index = location.state.__TSR_index
    const listIndex = useRef<number | undefined>(location.state.workspaceListIndex)
    const previousPaths = useRef(new Map<number, string>())
    const [opened, setOpened] = useState(false)
    const [frame, setFrame] = useState<HTMLDivElement | null>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    const id = useId()
    const open = opened && destination === '/sessions'
    const pending = useRef<(() => void) | null>(null)
    const waitingForPop = useRef<(() => void) | null>(null)
    const workspaceRef = usePwaScrollEdges(enabled, location.pathname)
    useSessionListViewport(Boolean(destination))
    useLayoutEffect(() => {
        previousPaths.current.set(index, location.pathname.replace(/\/$/, ''))
        if (destination === '/sessions') listIndex.current = index
        if (destination !== '/sessions') setOpened(false)
    }, [index, location.pathname, destination])

    useLayoutEffect(() => () => waitingForPop.current?.(), [])

    const back = useCallback((parent: string) => {
        const previous = previousPaths.current.get(index - 1)
        if (previous === parent || (
            location.state.workspaceListIndex === undefined && (
                (destination === '/browse' && previous === '/sessions/new')
                || (destination === '/sessions/new' && previous === '/browse')
            )
        )) {
            router.history.back()
            return
        }
        if (parent === '/sessions' && listIndex.current !== undefined && listIndex.current < index) {
            router.history.go(listIndex.current - index)
            return
        }
        void navigate({ to: parent, replace: true, resetScroll: false })
    }, [destination, index, location.state.workspaceListIndex, navigate, router])

    const select = (next: Destination) => {
        if (next === destination) {
            if (next === '/sessions') setOpened(value => !value)
            return
        }
        if (pending.current || waitingForPop.current) return
        const go = () => {
            const anchor = listIndex.current
            if (next === '/sessions') {
                if (anchor !== undefined && anchor < index) router.history.go(anchor - index)
                else void navigate({ to: '/sessions', replace: true, resetScroll: false })
                return
            }
            const show = (replace: boolean) => void navigate({
                to: next,
                search: next === '/sessions/new' ? { mode: 'project' } : {},
                replace,
                resetScroll: false,
                state: { workspaceListIndex: anchor },
            })
            // Discard any drill-down entries when switching away from a tab.
            // A browser Back from the new tab then reaches the original list.
            if (anchor !== undefined && index > anchor + 1) {
                waitingForPop.current = router.subscribe('onResolved', ({ toLocation }) => {
                    waitingForPop.current?.()
                    waitingForPop.current = null
                    if (toLocation.state.__TSR_index === anchor) show(false)
                })
                router.history.go(anchor - index)
            } else {
                show(destination !== '/sessions')
            }
        }
        if (!open) go()
        else {
            pending.current = go
            setOpened(false)
        }
    }

    // Let WebKit record the closed filter panel in its native back-swipe snapshot.
    useLayoutEffect(() => {
        if (open || !pending.current) return
        let paint = requestAnimationFrame(() => {
            paint = requestAnimationFrame(() => {
                const go = pending.current
                pending.current = null
                if (destination === '/sessions') go?.()
            })
        })
        return () => {
            cancelAnimationFrame(paint)
            pending.current = null
        }
    }, [destination, open])

    const close = useCallback(() => {
        setOpened(false)
        trigger.current?.focus({ preventScroll: true })
    }, [])
    useLayoutEffect(() => {
        if (!open || !frame?.parentElement) return
        const workspace = frame.parentElement
        const dismissOnBlankClick = (event: Event) => {
            if (event.defaultPrevented) return
            // Changing search scope can replace the clicked icon during React's
            // handler. The composed path retains its original panel ancestry.
            const interactive = '.session-dock, .session-dock-search-panel, button, a[href], [role="button"], [role="link"], input, select, textarea, [contenteditable]'
            if (event.composedPath().some(node => node instanceof Element && node.matches(interactive))) return
            close()
        }
        workspace.addEventListener('click', dismissOnBlankClick)
        return () => workspace.removeEventListener('click', dismissOnBlankClick)
    }, [open, frame, close])

    const searchPanel = useMemo(() => open && frame ? { host: frame, id, close } : null, [open, frame, id, close])
    const actions = [
        ['/sessions', 'sessions.heading', <><MessageIcon className="dock-chat-icon" /><SearchIcon className="dock-search-icon" /></>],
        ['/sessions/new', 'sessions.dock.new', <PlusIcon className="h-5 w-5" />],
        ['/browse', 'browse.nav', browseIcon],
        ['/settings', 'settings.title', settingsIcon],
    ] as const

    return (
        <WorkspaceBackContext.Provider value={enabled ? back : null}>
            <SearchPanelContext.Provider value={searchPanel}>
                <div ref={workspaceRef} data-workspace-pwa={enabled || undefined}
                    className={destination ? 'workspace-pwa-dock relative h-full min-h-0' : 'h-full min-h-0'}>
                    {children}
                    {destination && (
                        <div className="session-dock-frame" ref={setFrame}>
                            <div className="session-dock relative isolate" role="group" aria-label={t('sessions.dock.label')} data-glass-host="">
                                <GlassLayer material="clear" backdrop=".workspace-pwa-dock" tint={0.62} blur={10}
                                    swell={false} pull={false} optics={DOCK_OPTICS} />
                                <GlassLens value={destination} follow='[aria-current="page"]' orientation="horizontal" />
                                <div className="session-dock-selection" aria-hidden="true" style={{
                                    '--dock-action-count': actions.length,
                                    '--dock-active-index': actions.findIndex(([path]) => path === destination),
                                } as CSSProperties}>
                                    <div className="session-dock-selection-pill app-glass-selection" data-glass-highlight="" />
                                </div>
                                {actions.map(([path, label, icon]) => (
                                    <SessionListActionButton key={path} dock label={t(label)} icon={icon}
                                        active={destination === path}
                                        aria-current={destination === path ? 'page' : undefined}
                                        ref={path === '/sessions' ? trigger : undefined}
                                        title={path === '/sessions' && path === destination ? t('sessions.dock.searchAndFilter') : t(label)}
                                        aria-expanded={path === '/sessions' ? open : undefined}
                                        aria-controls={path === '/sessions' && open ? id : undefined}
                                        data-testid={path === '/sessions' ? 'session-list-view-button' : undefined}
                                        onClick={event => {
                                            releaseDockIcon(event.currentTarget, path)
                                            select(path)
                                        }}
                                        onKeyDown={event => { if (open && event.key === 'Escape') close() }}
                                    />
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </SearchPanelContext.Provider>
        </WorkspaceBackContext.Provider>
    )
}
