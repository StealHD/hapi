import { useLayoutEffect } from 'react'

const MIN_KEYBOARD_HEIGHT = 100

export function useSessionListViewport(enabled: boolean): void {
    useLayoutEffect(() => {
        if (!enabled) return
        const viewport = window.visualViewport
        if (!viewport) return
        const root = document.documentElement
        let resumeFrame = 0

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

        const measureAfterResume = () => {
            window.cancelAnimationFrame(resumeFrame)
            // The keyboard can disappear in the background without a resize.
            // Read the viewport after the foreground layout has been restored.
            if (document.visibilityState === 'visible') {
                resumeFrame = window.requestAnimationFrame(update)
            }
        }

        update()
        viewport.addEventListener('resize', update)
        viewport.addEventListener('scroll', update)
        window.addEventListener('resize', update)
        window.addEventListener('pageshow', measureAfterResume)
        document.addEventListener('visibilitychange', measureAfterResume)
        return () => {
            viewport.removeEventListener('resize', update)
            viewport.removeEventListener('scroll', update)
            window.removeEventListener('resize', update)
            window.removeEventListener('pageshow', measureAfterResume)
            document.removeEventListener('visibilitychange', measureAfterResume)
            window.cancelAnimationFrame(resumeFrame)
            reset()
        }
    }, [enabled])
}
