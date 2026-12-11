import { useLayoutEffect } from 'react'

const MIN_KEYBOARD_HEIGHT = 100

export function useSessionListViewport(enabled: boolean): void {
    useLayoutEffect(() => {
        if (!enabled) return
        const viewport = window.visualViewport
        if (!viewport) return
        const root = document.documentElement
        let measureFrame: number | null = null

        const reset = () => {
            root.style.removeProperty('--session-list-keyboard-bottom')
            root.style.removeProperty('--session-list-obscured-bottom')
        }

        const update = () => {
            if (document.visibilityState !== 'visible') return
            if (viewport.height <= 0 || viewport.scale > 1.01) return
            // A short initial report from iOS can differ by the status-bar
            // height. Keep the CSS layout until the keyboard takes more space.
            if (window.innerHeight - viewport.height < MIN_KEYBOARD_HEIGHT) {
                reset()
                return
            }

            const bottom = viewport.height + Math.max(0, viewport.offsetTop)
            root.style.setProperty('--session-list-keyboard-bottom', `${bottom}px`)
            root.style.setProperty('--session-list-obscured-bottom', `${Math.max(0, window.innerHeight - bottom)}px`)
        }

        const scheduleMeasure = () => {
            if (measureFrame !== null || document.visibilityState !== 'visible') return
            measureFrame = window.requestAnimationFrame(() => {
                measureFrame = null
                update()
            })
        }

        // Let CSS size the initial route, then measure once per frame. The
        // keyboard can disappear in the background without a resize event.
        scheduleMeasure()
        viewport.addEventListener('resize', scheduleMeasure)
        viewport.addEventListener('scroll', scheduleMeasure)
        window.addEventListener('resize', scheduleMeasure)
        window.addEventListener('pageshow', scheduleMeasure)
        document.addEventListener('visibilitychange', scheduleMeasure)
        return () => {
            viewport.removeEventListener('resize', scheduleMeasure)
            viewport.removeEventListener('scroll', scheduleMeasure)
            window.removeEventListener('resize', scheduleMeasure)
            window.removeEventListener('pageshow', scheduleMeasure)
            document.removeEventListener('visibilitychange', scheduleMeasure)
            if (measureFrame !== null) window.cancelAnimationFrame(measureFrame)
            reset()
        }
    }, [enabled])
}
