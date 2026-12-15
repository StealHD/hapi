import { useLayoutEffect, useRef } from 'react'

const SCROLLPORTS = '.app-scroll-y, .project-scroll'
const PAST_TOP = 'data-pwa-past-top'

function updateEdge(element: Element) {
    // WebKit can report negative positions during a pull-to-refresh.
    // No style changes after crossing the edge until the user returns.
    element.toggleAttribute(PAST_TOP, element.scrollTop > 1)
}

/** Keep the edge local to each scrollport, including retained list pages and
 * nested panels. Do not rerender the workspace on every scroll event. */
export function usePwaScrollEdges(enabled: boolean, route: string) {
    const root = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const workspace = root.current
        if (!enabled || !workspace) return
        const restore = () => workspace.querySelectorAll(SCROLLPORTS).forEach(updateEdge)
        const scroll = (event: Event) => {
            const target = event.target
            if (target instanceof Element && target.matches(SCROLLPORTS)) updateEdge(target)
        }
        restore()
        workspace.addEventListener('scroll', scroll, { capture: true, passive: true })
        window.addEventListener('pageshow', restore)
        return () => {
            workspace.removeEventListener('scroll', scroll, true)
            window.removeEventListener('pageshow', restore)
            workspace.querySelectorAll('[' + PAST_TOP + ']').forEach(node => node.removeAttribute(PAST_TOP))
        }
    }, [enabled, route])
    return root
}
