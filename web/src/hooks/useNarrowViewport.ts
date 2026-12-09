import { useEffect, useState } from 'react'

const NARROW_VIEWPORT_QUERY = '(max-width: 640px)'
const PHONE_LAYOUT_QUERY = '(max-width: 919px)'

/**
 * True when the viewport is narrow enough that the composer should collapse
 * value buttons (model / effort) into the settings sheet. SSR-safe: reports
 * the real match on first render on the client so a narrow first paint never
 * flashes controls the layout will hide.
 */
export function useNarrowViewport(): boolean {
    return useViewportMatch(NARROW_VIEWPORT_QUERY)
}

/** Single-column layout below the Tailwind split breakpoint. */
export function usePhoneLayout(): boolean {
    return useViewportMatch(PHONE_LAYOUT_QUERY)
}

function useViewportMatch(query: string): boolean {
    const [isNarrow, setIsNarrow] = useState(() => (
        typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia(query).matches
    ))

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
            return
        }
        const mql = window.matchMedia(query)
        const update = () => setIsNarrow(mql.matches)
        update()
        mql.addEventListener('change', update)
        return () => mql.removeEventListener('change', update)
    }, [query])

    return isNarrow
}
