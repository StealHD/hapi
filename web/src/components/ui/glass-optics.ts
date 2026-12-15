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

/** More frost at the rim as well as the center: a PWA row can pass
 * directly under the icon while the toolbar itself stays stationary. */
export const pwaHeaderLensOptics: GlassOptics = {
    ...headerLensOptics,
    clearBlur: 5.5,
    clearBlurEdge: 3.5,
    refraction: 0.65,
    bendDepth: 0.85,
    dispersion: 0.02,
    light: 0.72,
    dark: { tint: 0.55, borderAlpha: 0.13 },
}

/** Keep the bend near the edges so passing messages don't compete with the draft. */
export const composerOptics: GlassOptics = {
    bevel: 0.55,
    bendDepth: 0.65,
    frostEdge: 0.25,
    dispersion: 0.035,
    light: 0.65,
    borderColor: '#fff',
    borderAlpha: 0.4,
    dark: { borderAlpha: 0.14 },
    cursorLight: false,
    shadow: 0,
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

/** A frosted reading surface for menus and popovers above the transcript. */
export const chatPanelOptics: GlassOptics = {
    bendDepth: 0.45,
    frostMix: 1,
    saturation: 1.2,
    borderAlpha: 0.09,
    borderWidth: 0.85,
    light: 0.32,
    dark: { tintColor: '#202124', tint: 0.84, borderColor: '#ffffff', borderAlpha: 0.22 },
}

// Match the drawer on every passive composer surface, including its rim.
export const composerGlassOptics: GlassOptics = {
    ...surfaceOptics,
    ...chatPanelOptics,
    dispersion: 0.02,
    mirror: 0,
}
