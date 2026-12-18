import {
    createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useState,
    type Dispatch, type ReactNode, type SetStateAction
} from 'react'

type Picker = 'attachment' | 'schedule' | 'send'
export type HostSection = 'permission' | 'model' | 'effort'
type Panel = 'questions' | 'queue' | 'model' | Picker
type Panels = {
    id: string
    expanded: boolean
    setExpanded: Dispatch<SetStateAction<boolean>>
    hasStatusToggle: boolean
    registerToggle?: (button: HTMLButtonElement | null) => void
    queueSlot: HTMLSpanElement | null
    registerQueueSlot: (slot: HTMLSpanElement | null) => void
    queueOpen: boolean
    setQueueOpen: (open: boolean) => void
    modelId: string
    hostControlsModel: boolean
    modelOpen: boolean
    modelSection: HostSection
    toggleModel: (section: HostSection) => void
    tray: HTMLDivElement | null
    registerTray: (tray: HTMLDivElement | null) => void
    picker: Picker | null
    setPicker: (picker: Picker, open: boolean) => void
    close: () => void
    closing: Panel | null
}

const PanelContext = createContext<Panels | null>(null)

export function useComposerPanels() {
    return useContext(PanelContext)
}

// Portal out of the horizontally scrolling toolbar, into the same measured
// space as the question and queue panels. Ordinary browser dialogs stay local.
export function ComposerPanelArea({ floating, children }: { floating: boolean; children: ReactNode }) {
    const panels = useComposerPanels()
    return (
        <div ref={floating ? panels?.registerTray : undefined} className="chat-panel-area px-3">
            {children}
        </div>
    )
}

export function useComposerPicker(kind: Picker, disabled?: boolean) {
    const panels = useComposerPanels()
    const tray = panels?.tray
    const setPicker = panels?.setPicker
    const id = useId()
    const [localOpen, setLocalOpen] = useState(false)
    const open = tray ? panels.picker === kind : localOpen
    const closing = !!tray && panels.closing === kind
    const setOpen = useCallback((value: boolean) => {
        if (tray && setPicker) setPicker(kind, value)
        else setLocalOpen(value)
    }, [kind, setPicker, tray])

    useLayoutEffect(() => {
        if (disabled || tray) setLocalOpen(false)
        if (!tray || !setPicker) return
        if (disabled) setPicker(kind, false)
        return () => setPicker(kind, false)
    }, [disabled, kind, setPicker, tray])

    return {
        tray, open, setOpen, visible: open || closing,
        triggerProps: tray ? {
            'data-panel-trigger': kind,
            'aria-haspopup': 'dialog' as const,
            'aria-expanded': open,
            'aria-controls': open ? id : undefined,
        } : undefined,
        panelProps: tray ? {
            id, 'data-composer-panel': kind, 'data-open': open ? '' : undefined,
            inert: closing, 'aria-hidden': closing || undefined,
        } : undefined,
    }
}

export function useDesktopQuestionToggle() {
    const panel = useComposerPanels()
    return panel?.registerToggle ? {
        'data-panel-trigger': 'questions',
        ref: panel.registerToggle,
        onClick: () => panel.setExpanded(open => !open),
        'aria-controls': panel.id,
        'aria-expanded': panel.expanded
    } : undefined
}

export function useQuestionPanel() {
    const [expanded, setExpanded] = useState(false)
    const id = useId()
    return useComposerPanels() ?? { id, expanded, setExpanded, hasStatusToggle: false, closing: null }
}

// The question form stays mounted to preserve drafts. On a switch the next
// panel takes over immediately, so two panels can never add their heights.
export function ComposerPanelsProvider({ compact, hostControlsModel, children }: {
    compact: boolean
    hostControlsModel: boolean
    children: ReactNode
}) {
    const id = useId()
    const modelId = useId()
    const [active, setActive] = useState<Panel | null>(null)
    const [visible, setVisible] = useState<Panel | null>(null)
    const [queueSlot, registerQueueSlot] = useState<HTMLSpanElement | null>(null)
    const [tray, registerTray] = useState<HTMLDivElement | null>(null)
    const picker = active === 'attachment' || active === 'schedule' || active === 'send' ? active : null
    const setPicker = useCallback((kind: Picker, open: boolean) => {
        setActive(current => open ? kind : current === kind ? null : current)
    }, [])
    const [mounted, setMounted] = useState(false)
    const registerToggle = useCallback((button: HTMLButtonElement | null) => setMounted(Boolean(button)), [])
    const setExpanded = useCallback<Dispatch<SetStateAction<boolean>>>(action => {
        setActive(current => {
            const open = typeof action === 'function' ? action(current === 'questions') : action
            return open ? 'questions' : current === 'questions' ? null : current
        })
    }, [])
    const setQueueOpen = useCallback((open: boolean) => {
        setActive(current => open ? 'queue' : current === 'queue' ? null : current)
    }, [])
    const [modelSection, setModelSection] = useState<HostSection>('effort')
    const toggleModel = useCallback((section: HostSection) => {
        setModelSection(section)
        setActive(current => current === 'model' && modelSection === section ? null : 'model')
    }, [modelSection])
    const close = useCallback(() => setActive(null), [])

    // A control can disappear on a permission change or a switch to the editor.
    useLayoutEffect(() => {
        if (!hostControlsModel && active === 'model') close()
    }, [active, hostControlsModel, close])

    useEffect(() => {
        if (!tray || (!picker && active !== 'model')) return
        const dismiss = (event: PointerEvent) => {
            // Let the original button handle its own tap, including a second
            // tap to close. Other controls remain directly actionable.
            const target = event.target
            if (target instanceof Element && tray.parentElement?.contains(target)
                && target.closest(`[data-composer-panel="${active}"], [data-panel-trigger="${active}"]`)) return
            setActive(current => current === active ? null : current)
        }
        document.addEventListener('pointerdown', dismiss, true)
        return () => document.removeEventListener('pointerdown', dismiss, true)
    }, [active, picker, tray])

    useEffect(() => {
        if (!active) return
        const footer = (tray ?? queueSlot)?.closest<HTMLElement>('.chat-footer')
        if (!footer) return
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
            if (!(event.target instanceof Element) || !event.target.closest('[data-composer-panel], [data-panel-trigger]')) return
            event.preventDefault()
            close()
            const trigger = footer.querySelector<HTMLButtonElement>(`[data-panel-trigger="${active}"][aria-expanded="true"]`)
                ?? footer.querySelector<HTMLButtonElement>(`[data-panel-trigger="${active}"]`)
            trigger?.focus({ preventScroll: true })
        }
        footer.addEventListener('keydown', handleEscape)
        return () => footer.removeEventListener('keydown', handleEscape)
    }, [active, close, queueSlot, tray])

    useLayoutEffect(() => {
        if (active || !visible) {
            setVisible(active)
            return
        }
        if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
            setVisible(null)
            return
        }
        // Keep the closing content inert for the 140ms CSS transition. A
        // second tap cancels this cleanup without resetting the form.
        const timer = window.setTimeout(() => setVisible(null), 150)
        return () => window.clearTimeout(timer)
    }, [active, visible])

    const value = useMemo<Panels>(() => ({
        id, expanded: active === 'questions', setExpanded, hasStatusToggle: compact && mounted,
        registerToggle: compact ? registerToggle : undefined,
        queueSlot, registerQueueSlot, queueOpen: active === 'queue', setQueueOpen,
        modelId, hostControlsModel, modelOpen: active === 'model', modelSection, toggleModel, close,
        tray, registerTray, picker, setPicker,
        closing: active ? null : visible
    }), [active, close, compact, hostControlsModel, id, modelId, modelSection, mounted, queueSlot,
        registerToggle, setExpanded, setQueueOpen, toggleModel, visible, tray, picker, setPicker])

    return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>
}

export function StatusChevron() {
    return (
        <svg className="chat-status-chevron" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"
            fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="m3 5 3 3 3-3" />
        </svg>
    )
}
