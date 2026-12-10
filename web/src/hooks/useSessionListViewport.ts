import { useLayoutEffect } from 'react'

export function useSessionListViewport(enabled: boolean): void {
    useLayoutEffect(() => {
        if (!enabled) return
        const viewport = window.visualViewport
        if (!viewport) return
        const root = document.documentElement

        const update = () => {
            if (viewport.height <= 0 || viewport.scale > 1.01) return
            // Align the dock to the visible bottom even if iOS pans the viewport
            // to focus the search field or reports a shorter 100dvh in standalone.
            const bottom = viewport.height + Math.max(0, viewport.offsetTop)
            root.style.setProperty('--session-list-viewport-bottom', `${bottom}px`)
            root.style.setProperty('--session-list-obscured-bottom', `${Math.max(0, window.innerHeight - bottom)}px`)
        }

        update()
        viewport.addEventListener('resize', update)
        viewport.addEventListener('scroll', update)
        window.addEventListener('resize', update)
        return () => {
            viewport.removeEventListener('resize', update)
            viewport.removeEventListener('scroll', update)
            window.removeEventListener('resize', update)
            root.style.removeProperty('--session-list-viewport-bottom')
            root.style.removeProperty('--session-list-obscured-bottom')
        }
    }, [enabled])
}
