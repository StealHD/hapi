import type { GlassOptics } from '@/components/liquid-glass/glass-layer'

/** Soften the text passing under the icon while keeping the edge in focus. */
export const headerLensOptics: GlassOptics = {
    clearBlur: 3.6,
    clearBlurEdge: 0.5,
    dispersion: 0.06,
    bendDepth: 1.3,
    borderColor: '#fff',
    borderWidth: 0.75,
    borderAlpha: 0.4,
    outlineAlpha: 0.08,
    dark: { tint: 0.42, borderAlpha: 0.12 },
}

/** A shallow edge leaves the host theme and text contrast intact. */
export const surfaceOptics: GlassOptics = {
    bevel: 0.18,
    rim: 0.18,
    light: 0.32,
    fresnel: 0.12,
    reflection: 0.08,
    caustic: 0,
    cursorLight: false,
    shadow: 0,
}
