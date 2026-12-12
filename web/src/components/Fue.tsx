import { ControlButton } from '@/components/ui/glass-controls'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

/**
 * FueDot — small attention-getter for new features.
 *
 * Goes on top of an existing affordance (button, link, icon). The host
 * element should be `position: relative` so this absolute child anchors
 * to it. Pulses while `pulsing` is true to draw the eye, then settles
 * to a static dot once the user has engaged with it (the parent's
 * useFue hook flips `pulsing` to false during the acknowledge window).
 *
 * Visual: 8px circle, defaulting to the theme accent. Caller can override `color`
 * with any Tailwind bg-* class to match the feature's theme.
 *
 * NOT a counter. The entry counter is a separate badge component — by
 * design FUE marker and entry-count badge are mutually exclusive (see
 * the wiring in ComposerButtons): user is either being onboarded OR
 * being told how many items they have stashed, never both.
 */
export function FueDot(props: {
    pulsing?: boolean
    color?: string
    ariaLabel?: string
    className?: string
}) {
    const color = props.color ?? 'bg-[var(--app-link)]'
    return (
        <span
            role={props.ariaLabel ? 'status' : undefined}
            aria-label={props.ariaLabel}
            aria-hidden={props.ariaLabel ? undefined : true}
            className={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ${color} shadow-sm ${props.pulsing ? 'animate-pulse' : ''} ${props.className ?? ''}`.trim()}
        />
    )
}

// Auto-discovered features share the composer's normal flow so their
// explanation can never cover the input, status or approval actions.
export function FueInlineHint(props: {
    title: string
    body: ReactNode
    closeAriaLabel: string
    onDismiss: () => void
}) {
    const [open, setOpen] = useState(false)
    const id = useId()
    useEffect(() => {
        const dismiss = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) props.onDismiss()
        }
        window.addEventListener('keydown', dismiss)
        return () => window.removeEventListener('keydown', dismiss)
    }, [props.onDismiss])

    return (
        <div role="dialog" data-fue-callout="true" aria-label={props.title} className="chat-feature-hint">
            <div className="flex items-center">
                <ControlButton
                    type="button"
                    aria-controls={id}
                    aria-expanded={open}
                    onClick={() => setOpen(value => !value)}
                    className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-full pl-3 text-left font-medium"
                >
                    <span className="truncate">{props.title}</span>
                    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true" className={open ? 'shrink-0 rotate-180' : 'shrink-0'}>
                        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                </ControlButton>
                <ControlButton
                    type="button"
                    aria-label={props.closeAriaLabel}
                    onClick={props.onDismiss}
                    className="grid size-[44px] shrink-0 place-items-center rounded-full"
                >
                    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path d="m4 4 8 8m0-8-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                    </svg>
                </ControlButton>
            </div>
            <div id={id} hidden={!open} className="max-h-[20dvh] overflow-y-auto break-words px-3 pb-3 text-[var(--app-fg)]">
                {props.body}
            </div>
        </div>
    )
}

/**
 * Compute viewport-clamped placement for a callout anchored above its
 * affordance. Pure function so it's testable.
 *
 * Strategy:
 * - Vertical: float above the anchor with `gap` px of breathing room.
 *   If there's not enough room above, drop below instead.
 * - Horizontal: align callout left edge with anchor left edge by default
 *   (the affordance is typically left-justified in a toolbar so the
 *   callout extends rightward to stay on-screen). Clamp to viewport
 *   bounds with `margin` px of padding.
 */
export function computeFueCalloutPlacement(params: {
    anchor: { top: number; right: number; bottom: number; left: number }
    panelWidth: number
    panelHeight: number
    viewport: { width: number; height: number; offsetTop?: number; offsetLeft?: number }
    gap?: number
    margin?: number
}): { top: number; left: number; placement: 'above' | 'below' } {
    const gap = params.gap ?? 8
    const margin = params.margin ?? 8
    const vTop = params.viewport.offsetTop ?? 0
    const vLeft = params.viewport.offsetLeft ?? 0
    const vRight = vLeft + params.viewport.width
    const vBottom = vTop + params.viewport.height

    const minLeft = vLeft + margin
    const maxLeft = Math.max(minLeft, vRight - params.panelWidth - margin)
    const left = Math.min(Math.max(params.anchor.left, minLeft), maxLeft)

    const spaceAbove = params.anchor.top - gap - (vTop + margin)
    const placement: 'above' | 'below' =
        spaceAbove >= params.panelHeight ? 'above' : 'below'

    const top =
        placement === 'above'
            ? Math.max(vTop + margin, params.anchor.top - gap - params.panelHeight)
            : Math.min(
                  vBottom - margin - params.panelHeight,
                  params.anchor.bottom + gap
              )

    return { top, left, placement }
}

/**
 * FueCallout — small popover that explains a feature on first reveal.
 *
 * Renders into a portal at document.body so it escapes any
 * `overflow: hidden` ancestor (the composer toolbar lives inside one,
 * which clips the popover otherwise). Position is computed from the
 * anchor's bounding rect on mount and on viewport changes.
 *
 * Lifetime is owned by the parent (typically by useFue's `status`):
 * mount when `status === 'engaging'`, unmount after explicit dismissal.
 */
export function FueCallout(props: {
    title: string
    body: ReactNode
    /** Called when the user clicks "Got it" or the X. The callout requires
     *  affirmative action — there is no auto-timeout. Reading speed varies
     *  and silently disappearing popovers undercut user trust. */
    onDismiss: () => void
    /** Label for the affirmative "Got it" button. Defaults to "Got it". */
    dismissLabel?: string
    /** Aria label for the small X close button. Defaults to "Dismiss". */
    closeAriaLabel?: string
    anchorRef: RefObject<HTMLElement | null>
    /** Override the default panel width. */
    width?: number
    style?: CSSProperties
}) {
    const panelWidth = props.width ?? 256
    const panelRef = useRef<HTMLDivElement>(null)
    const [pos, setPos] = useState<{
        top: number
        left: number
        placement: 'above' | 'below'
    } | null>(null)

    // Esc-to-dismiss for keyboard users.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') props.onDismiss()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [props])

    // Position once the anchor is mounted; re-position on viewport / panel size
    // changes. useLayoutEffect so first paint already has correct position
    // (avoids a flash at 0,0). Measure the real panel height — multi-line FUE
    // bodies are taller than the old 96px estimate and would overlap the
    // composer if we kept the hard-code.
    useLayoutEffect(() => {
        const anchor = props.anchorRef.current
        if (!anchor) return

        function measure() {
            const a = props.anchorRef.current
            if (!a) return
            const rect = a.getBoundingClientRect()
            const vp = window.visualViewport
            const measured = panelRef.current?.getBoundingClientRect().height ?? 0
            const panelHeight = measured > 0 ? measured : 96
            setPos(
                computeFueCalloutPlacement({
                    anchor: rect,
                    panelWidth,
                    panelHeight,
                    viewport: {
                        width: vp?.width ?? window.innerWidth,
                        height: vp?.height ?? window.innerHeight,
                        offsetLeft: vp?.offsetLeft ?? 0,
                        offsetTop: vp?.offsetTop ?? 0,
                    },
                })
            )
        }
        measure()
        const panel = panelRef.current
        const resizeObserver =
            typeof ResizeObserver !== 'undefined' && panel
                ? new ResizeObserver(() => measure())
                : null
        if (panel && resizeObserver) resizeObserver.observe(panel)
        window.addEventListener('resize', measure, { passive: true })
        window.addEventListener('scroll', measure, { passive: true, capture: true })
        window.visualViewport?.addEventListener('resize', measure, { passive: true })
        window.visualViewport?.addEventListener('scroll', measure, { passive: true })
        return () => {
            resizeObserver?.disconnect()
            window.removeEventListener('resize', measure)
            window.removeEventListener('scroll', measure, true)
            window.visualViewport?.removeEventListener('resize', measure)
            window.visualViewport?.removeEventListener('scroll', measure)
        }
    }, [props.anchorRef, panelWidth, props.title, props.body])

    if (typeof document === 'undefined') return null

    const node = (
        <div
            ref={panelRef}
            role="dialog"
            aria-label={props.title}
            // Portals to document.body, so ancestor-containment checks (blur
            // collapse, Radix dialog outside-interaction) can't see this as
            // "inside". Callers detect it via this marker instead.
            data-fue-callout="true"
            style={
                pos
                    ? {
                          position: 'fixed',
                          top: pos.top,
                          left: pos.left,
                          width: panelWidth,
                          // A modal host (e.g. Radix Dialog) sets
                          // document.body's pointer-events to none and only
                          // re-enables its own content node — this portal is
                          // a separate sibling of that node, so without this
                          // override its buttons would inherit "none" and be
                          // un-clickable by a real pointer while the modal is
                          // open. Harmless outside a modal context.
                          pointerEvents: 'auto',
                          ...props.style,
                      }
                    : { position: 'fixed', visibility: 'hidden', width: panelWidth }
            }
            className="glass-panel z-[75] max-h-[min(75dvh,calc(var(--app-viewport-height,100dvh)-16px))] max-w-[calc(100vw-16px)] overflow-y-auto rounded-2xl border border-[var(--app-divider)] bg-[var(--app-dialog-bg)] p-3 text-[0.8125rem] text-[var(--app-fg)] shadow-lg"
        >
            <div className="flex items-start gap-2">
                <div className="flex-1 min-w-0">
                    <div className="font-semibold mb-1 text-[var(--app-link)]">
                        {props.title}
                    </div>
                    <div className="text-[var(--app-fg)] leading-snug">
                        {props.body}
                    </div>
                </div>
                <ControlButton
                    type="button"
                    onClick={props.onDismiss}
                    aria-label={props.closeAriaLabel ?? 'Dismiss'}
                    className="flex size-[44px] shrink-0 -mr-2 -mt-2 items-center justify-center rounded-full text-[var(--app-fg)]/60 hover:bg-[var(--app-fg)]/10 hover:text-[var(--app-fg)]"
                >
                    <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    >
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                </ControlButton>
            </div>
            {/* Affirmative-action dismiss. No auto-timeout: reading speed
                varies, and a popover that disappears on its own undercuts
                the "user is in control" model. */}
            <div className="mt-3 flex justify-end">
                <ControlButton
                    type="button"
                    onClick={props.onDismiss}
                    className="min-h-[44px] rounded-full bg-[var(--app-subtle-bg)] px-4 text-sm font-semibold text-[var(--app-link)] hover:bg-[var(--app-secondary-bg)]"
                >
                    {props.dismissLabel ?? 'Got it'}
                </ControlButton>
            </div>
        </div>
    )

    return createPortal(node, document.body)
}
