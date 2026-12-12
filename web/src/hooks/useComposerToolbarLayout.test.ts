import { beforeEach, describe, expect, it } from 'vitest'
import {
    DEFAULT_COMPOSER_TOOLBAR_LAYOUT,
    moveComposerToolbarItem,
    moveComposerToolbarItemInSingleLayout,
    normalizeComposerToolbarLayout,
} from './useComposerToolbarLayout'

describe('DEFAULT_COMPOSER_TOOLBAR_LAYOUT', () => {
    it('keeps abort last in the default order', () => {
        expect(DEFAULT_COMPOSER_TOOLBAR_LAYOUT.left).toEqual([
            'attachment',
            'permission',
            'context',
            'settings',
            'expand',
            'fast',
            'model',
            'effort',
            'terminal',
            'switch',
            'voiceMic',
            'scratchlist',
            'schedule',
            'abort',
        ])
        expect(DEFAULT_COMPOSER_TOOLBAR_LAYOUT.hidden).toEqual([])
    })
})

describe('normalizeComposerToolbarLayout', () => {
    beforeEach(() => localStorage.clear())

    it('falls back to the default layout for invalid data', () => {
        expect(normalizeComposerToolbarLayout(null)).toEqual(DEFAULT_COMPOSER_TOOLBAR_LAYOUT)
    })

    it('keeps valid order, removes duplicates, and appends newly introduced items', () => {
        const result = normalizeComposerToolbarLayout({
            mode: 'split',
            left: ['settings', 'attachment', 'settings', 'unknown'],
            right: ['abort', 'schedule', 'attachment'],
        })

        expect(result.mode).toBe('split')
        expect(result.left.filter(item => item === 'settings' || item === 'attachment')).toEqual(['settings', 'attachment'])
        expect(result.right).toEqual(['abort', 'schedule'])
        expect([...result.left, ...result.right, ...result.hidden]).toHaveLength(DEFAULT_COMPOSER_TOOLBAR_LAYOUT.left.length)
    })

    it('preserves hidden tools and keeps newly introduced tools visible', () => {
        const result = normalizeComposerToolbarLayout({
            mode: 'left',
            left: ['attachment'],
            right: [],
            hidden: ['settings', 'abort', 'settings'],
        })

        expect(result.hidden).toEqual(['settings', 'abort'])
        expect(result.left).toContain('schedule')
        expect(result.left).not.toContain('settings')
    })

    it('places the new fast control beside the model in a saved layout', () => {
        const layout = normalizeComposerToolbarLayout({ mode: 'split', left: ['settings'], right: ['model'] })
        expect(layout.right.slice(0, 2)).toEqual(['fast', 'model'])
    })

    it('migrates permission and context beside attachment in its saved group without reordering other buttons', () => {
        const layout = normalizeComposerToolbarLayout({
            mode: 'split', left: ['terminal'], right: ['model', 'attachment', 'effort'], hidden: ['settings'],
        })
        expect(layout.right).toEqual(['fast', 'model', 'attachment', 'permission', 'context', 'effort'])
        expect(layout.hidden).toEqual(['settings'])
        expect(normalizeComposerToolbarLayout(layout)).toEqual(layout)
    })

    it('keeps permission visible when attachment was hidden and honors an explicit permission override', () => {
        const layout = normalizeComposerToolbarLayout({ mode: 'left', left: ['settings'], hidden: ['attachment'] })
        expect(layout.left[0]).toBe('permission')
        expect(layout.hidden).toEqual(['attachment'])

        const hidden = moveComposerToolbarItem(layout, 'permission', 'hidden', 0)
        expect(normalizeComposerToolbarLayout(hidden)).toEqual(hidden)
        const moved = moveComposerToolbarItem(hidden, 'permission', 'right', 0)
        expect(normalizeComposerToolbarLayout(moved)).toEqual(moved)
    })

    it('places context after a moved permission and keeps its own saved position or visibility', () => {
        const layout = normalizeComposerToolbarLayout({
            mode: 'split', left: ['attachment'], right: ['permission', 'effort'],
        })
        expect(layout.right).toEqual(['permission', 'context', 'effort'])
        const moved = moveComposerToolbarItem(layout, 'context', 'left', 0)
        expect(normalizeComposerToolbarLayout(moved)).toEqual(moved)
        const hidden = moveComposerToolbarItem(moved, 'context', 'hidden', 0)
        expect(normalizeComposerToolbarLayout(hidden)).toEqual(hidden)
    })

    it('places context after attachment or at the left edge when permission is hidden', () => {
        const layout = normalizeComposerToolbarLayout({
            mode: 'split', left: ['settings'], right: ['attachment', 'effort'], hidden: ['permission'],
        })
        expect(layout.right).toEqual(['attachment', 'context', 'effort'])
        const noAnchor = normalizeComposerToolbarLayout({
            mode: 'split', left: ['settings'], hidden: ['attachment', 'permission'],
        })
        expect(noAnchor.left[0]).toBe('context')
        expect(noAnchor.hidden).toEqual(['attachment', 'permission'])
    })

    it('moves tools between visible and hidden groups without duplication', () => {
        const hidden = moveComposerToolbarItem(DEFAULT_COMPOSER_TOOLBAR_LAYOUT, 'terminal', 'hidden', 0)
        expect(hidden.hidden).toEqual(['terminal'])
        expect(hidden.left).not.toContain('terminal')

        const visible = moveComposerToolbarItem(hidden, 'terminal', 'right', 0)
        expect(visible.hidden).toEqual([])
        expect(visible.right).toEqual(['terminal'])
    })

    it('reorders across a hidden split boundary in single-column modes', () => {
        const layout = normalizeComposerToolbarLayout({
            mode: 'right',
            left: ['attachment', 'settings', 'model', 'effort', 'terminal'],
            right: ['abort', 'switch', 'voiceMic', 'scratchlist', 'schedule'],
        })
        const result = moveComposerToolbarItemInSingleLayout(layout, 'attachment', 9)

        expect([...result.left, ...result.right].slice(0, 12)).toEqual([
            'permission',
            'context',
            'settings',
            'fast',
            'model',
            'effort',
            'terminal',
            'expand',
            'abort',
            'attachment',
            'switch',
            'voiceMic',
        ])
        expect(result.left).toHaveLength(layout.left.length)
    })
})
