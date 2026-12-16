import { ChatGlassSurface } from '@/components/ui/ChatGlassSurface'
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { ControlButton } from '@/components/ui/glass-controls'
import { CheckIcon } from '@/components/icons'
import './composer-picker.css'

export type ComposerSection = 'modelQuick' | 'model' | 'effort' | 'permission' | 'collaboration' | null

export function ComposerChoice(props: {
    label: string
    description?: string
    icon?: ReactNode
    selected: boolean
    disabled: boolean
    onSelect: () => void
}) {
    return (
        <ControlButton type="button" className="composer-choice"
            aria-pressed={props.selected} disabled={props.disabled}
            onMouseDown={event => event.preventDefault()} onClick={props.onSelect}>
            {props.icon}
            <span>{props.label}{props.description && <small>{props.description}</small>}</span>
            {props.selected && <CheckIcon className="size-[18px] shrink-0" />}
        </ControlButton>
    )
}

export function ComposerPicker(props: {
    panel: RefObject<HTMLDivElement | null>
    anchor: RefObject<HTMLButtonElement | null>
    section: ComposerSection
    compactModels?: boolean
    label: string
    children: ReactNode
}) {
    const { panel, anchor, section, compactModels } = props
    const scrollRef = useRef<HTMLDivElement>(null)
    // Keyboard activation starts at the selected option. Pointer activation
    // leaves focus alone, especially when the software keyboard is visible.
    useLayoutEffect(() => {
        const node = panel.current
        if (!node) return
        const selected = node.querySelector<HTMLButtonElement>('button:enabled[aria-pressed="true"]')
        if (anchor.current?.matches(':focus-visible')) {
            (selected ?? node.querySelector<HTMLButtonElement>('button:enabled'))?.focus({ preventScroll: true })
        }
    }, [panel, anchor])

    // Measure the actual composer column, which can sit beside a desktop
    // sidebar or above an onscreen keyboard. Keep the triggers reachable.
    useLayoutEffect(() => {
        const node = panel.current
        const content = scrollRef.current
        const container = node?.offsetParent
        if (!node || !content || !(container instanceof HTMLElement)) return
        const viewport = window.visualViewport
        const update = () => {
            const bounds = container.getBoundingClientRect()
            const trigger = anchor.current
            const button = trigger?.getBoundingClientRect()
            const viewportTop = (viewport?.offsetTop ?? 0) + 12
            const viewportBottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - 12
            const heightLimit = compactModels ? 320 : 352
            const desiredHeight = Math.min(heightLimit, content.scrollHeight)
            const top = bounds.top - viewportTop >= desiredHeight + 8
                ? bounds.top
                : button?.top ?? container.querySelector('[data-composer-toolbar]')?.getBoundingClientRect().top ?? bounds.top
            // In an expanded editor the collaboration trigger sits at the top of the screen.
            const below = (button?.bottom ?? bounds.bottom) + 8
            const spaceAbove = top - viewportTop - 8
            const spaceBelow = viewportBottom - below
            const openBelow = spaceAbove < desiredHeight && spaceBelow > spaceAbove
            const width = node.offsetWidth
            const center = button ? button.left + button.width / 2 - bounds.left : 0
            node.style.insetInlineStart = Math.max(0, Math.min(center - width / 2, bounds.width - width)) + 'px'
            node.style.top = openBelow ? (below - bounds.top) + 'px' : 'auto'
            node.style.bottom = openBelow ? 'auto' : (bounds.bottom - top + 8) + 'px'
            node.style.transformOrigin = openBelow ? 'top center' : 'bottom center'
            node.style.maxHeight = Math.max(44, Math.min(heightLimit, openBelow ? spaceBelow : spaceAbove)) + 'px'
        }
        update()
        const selected = node.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
        if (section && selected && selected.offsetTop + selected.offsetHeight > content.clientHeight) {
            content.scrollTop = selected.offsetTop - (content.clientHeight - selected.offsetHeight) / 2
        }
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
        observer?.observe(container)
        observer?.observe(node)
        window.addEventListener('resize', update)
        viewport?.addEventListener('resize', update)
        viewport?.addEventListener('scroll', update)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', update)
            viewport?.removeEventListener('resize', update)
            viewport?.removeEventListener('scroll', update)
        }
    }, [panel, anchor, section, compactModels])
    return (
        <ChatGlassSurface className="composer-picker glass-panel glass-surface" data-composer-picker={section ?? 'settings'} ref={panel}
            role="group" data-compact-models={compactModels || undefined} aria-label={props.label}
            onKeyDown={event => {
                if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
                const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
                if (!buttons.length) return
                event.preventDefault()
                const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
                buttons[next].focus()
            }}>
            <div ref={scrollRef} className="composer-picker-scroll">{props.children}</div>
        </ChatGlassSurface>
    )
}
