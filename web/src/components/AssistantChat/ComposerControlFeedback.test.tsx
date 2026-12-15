import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { ComposerControlFeedback } from './ComposerControlFeedback'

describe('composer control feedback', () => {
    afterEach(() => {
        cleanup()
        vi.useRealTimers()
    })

    it('does not flash on a quick response or leave a delayed notice after unmount', () => {
        vi.useFakeTimers()
        const view = render(<I18nProvider><ComposerControlFeedback pending="Switching model" /></I18nProvider>)
        act(() => { vi.advanceTimersByTime(179) })
        expect(screen.queryByRole('status')).toBeNull()
        view.unmount()
        act(() => { vi.advanceTimersByTime(250) })
        expect(screen.queryByRole('status')).toBeNull()
    })

    it('shows the error instead of the pending spinner even if refresh is still running', () => {
        vi.useFakeTimers()
        const close = vi.fn()
        const feedback = (error?: string) => (
            <I18nProvider><ComposerControlFeedback pending="Switching model" error={error} onDismiss={close} /></I18nProvider>
        )
        const view = render(feedback())
        act(() => { vi.advanceTimersByTime(180) })
        expect(screen.getByRole('status')).toHaveTextContent('Switching model')
        view.rerender(feedback('Not confirmed'))
        act(() => { vi.advanceTimersByTime(5_000) })
        expect(screen.getByRole('alert')).toHaveTextContent('Not confirmed')
        expect(screen.queryByRole('status')).toBeNull()
        fireEvent.click(screen.getByRole('button'))
        expect(close).toHaveBeenCalledOnce()
    })
})
