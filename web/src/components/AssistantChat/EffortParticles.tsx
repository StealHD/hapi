import { useEffect, useRef } from 'react'

type Effect = 'ultra' | 'persistent'
const circle = 2 * Math.PI

// Keep movement continuous from one resting point to the next. Seeded
// coordinates also give reduced-motion users a complete, static star field.
function unit(index: number, channel: number) {
    const value = Math.sin(index * 37.7 + channel * 91.3 + 7) * 17921.74
    return value - Math.floor(value)
}
const stars = Array.from({ length: 29 }, (_, i) => ({
    phase: circle * ((i * 0.618 + unit(i, 1) * 0.1) % 1),
    width: .285 + .198 * unit(i, 2),
    height: .17 + .235 * unit(i, 3),
    speed: .50 + .51 * unit(i, 4),
    radius: .55 + unit(i, 5),
    period: 1.3 + 1.85 * unit(i, 6),
    offset: (i + .25 + .5 * unit(i, 7)) / 14
}))

export function EffortParticles({ effect, fast }: { effect: Effect; fast: boolean }) {
    const canvas = useRef<HTMLCanvasElement>(null)
    const speed = useRef(1)
    useEffect(() => { speed.current = fast ? 1.5 : 1 }, [fast])
    useEffect(() => {
        const node = canvas.current
        if (!node || typeof window.matchMedia !== 'function') return
        const ctx = node.getContext('2d')
        if (!ctx) return
        const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
        let frame = 0, last = -1, elapsed = 0
        let width = 0, height = 0
        const draw = (seconds: number, still: boolean) => {
            ctx.clearRect(0, 0, width, height)
            const orbit = effect === 'persistent'
            const count = orbit ? stars.length : 14
            const sweep = !still && orbit && seconds < .65 ? 1.15 - 2 * seconds : -1
            ctx.fillStyle = '#fff'
            for (let i = 0; i < count; i++) {
                const star = stars[i]
                let x: number, y: number, radius: number, alpha: number
                if (orbit) {
                    const angle = star.phase + star.speed * seconds
                    x = (.5 + star.width * Math.cos(angle)) * width
                    y = (.5 + star.height * Math.sin(angle)) * height
                    const light = Math.max(0, 1 - Math.abs(x / width - sweep) * 5)
                    radius = star.radius * (1 + .9 * light)
                    alpha = .48 + star.height * .75 + .2 * light
                } else {
                    const phase = star.phase + seconds / star.period * Math.PI
                    x = star.offset * width + 3.6 * Math.cos(phase)
                    y = height * .5 + 7 * Math.sin(phase * .83)
                    radius = .62 + star.radius * .47
                    alpha = (.62 + .2 * Math.cos(phase * 1.64)) * Math.min(1, x / 7, (width - x) / 7)
                }
                ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
                ctx.beginPath()
                ctx.arc(x, y, radius, 0, circle)
                ctx.fill()
            }
        }
        const tick = (now: number) => {
            if (document.hidden || motion.matches) return
            // Draw once per display frame. Preserve phase on a speed change
            // and bound jumps if the event loop stalls or the tab resumes.
            if (last >= 0) elapsed += Math.min(40, now - last) * speed.current / 1000
            last = now
            draw(elapsed, false)
            frame = requestAnimationFrame(tick)
        }
        const restart = () => {
            cancelAnimationFrame(frame)
            last = -1
            if (document.hidden) return
            const dpr = Math.min(window.devicePixelRatio || 1, 2)
            width = node.clientWidth
            height = node.clientHeight
            node.width = Math.round(width * dpr)
            node.height = Math.round(height * dpr)
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            draw(elapsed, motion.matches)
            if (!motion.matches && width && height) frame = requestAnimationFrame(tick)
        }
        const observer = new ResizeObserver(restart)
        observer.observe(node)
        motion.addEventListener('change', restart)
        document.addEventListener('visibilitychange', restart)
        restart()
        return () => {
            cancelAnimationFrame(frame)
            observer.disconnect()
            motion.removeEventListener('change', restart)
            document.removeEventListener('visibilitychange', restart)
        }
    }, [effect])
    return <canvas ref={canvas} aria-hidden="true" className="codex-effort-particles" data-effect={effect} />
}
