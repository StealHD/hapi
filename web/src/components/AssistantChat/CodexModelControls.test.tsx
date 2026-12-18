import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StatusBar } from './StatusBar'
import { I18nProvider } from '@/lib/i18n-context'
import { CodexModelControls, codexPickerName, modelSliderLevels } from './CodexModelControls'
import { CodexTurnUsageButton, formatTurnElapsed, formatTurnTokens, TurnElapsed } from './CodexTurnUsageButton'

afterEach(cleanup)

const options = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].map(value => ({ value }))
function show(level: string, readOnly = false, list = options, fast = false) {
    const onEffort = vi.fn(), onFast = vi.fn(), onModels = vi.fn()
    const previousLevel = { current: null }
    const view = (current: string) => <I18nProvider>
        <CodexModelControls anchor={{ current: null }} panel={{ current: null }}
            name="Astra" current={current} defaultLevel="high" options={list}
            disabled={false} readOnly={readOnly} previousLevel={previousLevel} fast={fast}
            onEffort={onEffort} onFast={onFast} onModels={onModels} />
    </I18nProvider>
    const { rerender } = render(view(level))
    return { onEffort, onFast, onModels, update: (current: string) => rerender(view(current)) }
}

describe('mobile Codex model panel', () => {
    it('keeps custom names intact and presents the same readable model in both pickers', () => {
        expect(codexPickerName('GPT-6.3-Astra')).toBe('GPT-6.3 Astra')
        expect(codexPickerName('gpt-6.2-sol')).toBe('GPT-6.2 Sol')
        expect(codexPickerName('gpt-6.3-astra-custom')).toBe('gpt-6.3-astra-custom')
        expect(codexPickerName('Recommended by host')).toBe('Recommended by host')
    })

    it.each([false, true])('keeps fixed ticks and removes every particle canvas below Ultra (Fast=%s)', fast => {
        const { update } = show('low', false, options, fast)
        for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
            update(level)
            const track = document.querySelector('.codex-effort-track')!
            expect(track.querySelectorAll('i')).toHaveLength(6)
            expect(track.querySelector('.codex-effort-fill')).toBeInTheDocument()
            expect(track.querySelector('canvas')).toBeNull()
        }
    })

    it('keeps Ultra on the slider and puts Persistent on its own reversible switch', () => {
        expect(modelSliderLevels([...options, { value: 'Auto' }, { value: 'Max' }]))
            .toEqual(['low','medium','high','xhigh','max','ultra'])
        const { onEffort, update } = show('max')
        expect(screen.getByRole('slider')).toHaveAttribute('max', '5')
        const toggle = screen.getAllByRole('switch')[1]!
        fireEvent.click(toggle)
        expect(onEffort).toHaveBeenCalledWith('persistent')
        update('persistent')
        expect(toggle).toHaveAttribute('aria-checked', 'true')
        fireEvent.click(toggle)
        expect(onEffort).toHaveBeenLastCalledWith('max')
        update('max')
        fireEvent.change(screen.getByRole('slider'), { target: { value: '5' } })
        expect(onEffort).toHaveBeenLastCalledWith('ultra')
        fireEvent.click(screen.getAllByRole('button')[1]!)
        expect(onEffort).toHaveBeenLastCalledWith(null)
    })
    it('honours catalogs that lack Persistent', () => {
        const { onEffort } = show('max', false, options.slice(0, 6))
        const toggle = screen.getAllByRole('switch')[1]!
        expect(toggle).toBeDisabled()
        fireEvent.click(toggle)
        expect(onEffort).not.toHaveBeenCalled()
    })
    it('does not write through a disabled Mac control', () => {
        const { onFast, onEffort, onModels } = show('high', true)
        for (const el of [...screen.getAllByRole('button'), ...screen.getAllByRole('switch'), screen.getByRole('slider')]) {
            expect(el).toBeDisabled()
            fireEvent.click(el)
        }
        expect(onFast).not.toHaveBeenCalled()
        expect(onModels).not.toHaveBeenCalled()
        expect(onEffort).not.toHaveBeenCalled()
    })
})

describe('turn totals', () => {
    it('ticks both visible timers on the turn boundary when details mount later', () => {
        vi.useFakeTimers()
        try {
            vi.setSystemTime(10_000)
            const timers = (details: boolean) => <>
                <TurnElapsed startedAt={9000} />
                {details && <TurnElapsed startedAt={9000} />}
            </>
            const { container, rerender, unmount } = render(timers(false))
            act(() => { vi.advanceTimersByTime(380) })
            rerender(timers(true))
            expect(container).toHaveTextContent('00:0100:01')
            act(() => { vi.advanceTimersByTime(120) })
            expect(container).toHaveTextContent('00:0200:02')
            act(() => { vi.advanceTimersByTime(1000) })
            expect(container).toHaveTextContent('00:0300:03')
            unmount()
        } finally {
            vi.useRealTimers()
        }
    })

    it('shows a running timer on the status side, preserves permissions and clears the timer when idle', () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(300000)
        const view = (thinking: boolean, turn = 'current') => <I18nProvider>
            <StatusBar active thinking={thinking} agentFlavor="codex" permissionMode="autoReview"
                turnMeter activeTurnStartedAt={270000} agentState={{codexActiveTurnId: turn,
                    codexTurnUsage: {turnId: 'current', startedAt: 144000, input: 11800, output: 1000, finished: false}}} />
        </I18nProvider>
        try {
            const { container, rerender } = render(view(true))
            expect(container.querySelector('.chat-quota-trigger')).toHaveTextContent('02:36')
            expect(container.querySelector('.chat-composer-status')).not.toHaveTextContent('Auto')
            expect(screen.getByTestId('codex-turn-usage')).toHaveTextContent('12.8K')
            rerender(view(true, 'different'))
            expect(container.querySelector('.chat-quota-trigger')).toHaveTextContent('00:30')
            rerender(view(false))
            expect(container.querySelector('.chat-turn-elapsed')).toBeNull()
        } finally { clock.mockRestore() }
    })

    it('does not double count cached input or reasoning and hides stale turns', () => {
        const codexTurnUsage = { turnId: 't', input: 12000, cached: 6000, output: 800, reasoning: 400, finished: true, durationMs: 206000 }
        const view = (id?: string) => <I18nProvider>
            <CodexTurnUsageButton state={{ codexSessionTokens: 58950, codexTurnUsage, codexActiveTurnId: id }} />
        </I18nProvider>
        const { rerender } = render(view())
        expect(screen.getByTestId('codex-turn-usage')).toHaveTextContent('12.8K')
        fireEvent.click(screen.getByTestId('codex-turn-usage'))
        expect(screen.getByText('03:26')).toBeVisible()
        expect(screen.getByText('58,950')).toBeVisible()
        expect(screen.getByText('12,800')).toBeVisible()
        rerender(view('next'))
        expect(screen.getByTestId('codex-turn-usage')).toHaveTextContent('Token')
        expect(screen.queryByText('03:26')).toBeNull()
        expect(screen.queryByText('12,800')).toBeNull()
        expect(screen.getByText('58,950')).toBeVisible()
    })
    it('shows an exact short count and readable rounded totals and durations', () => {
        expect(formatTurnTokens(982)).toBe('982')
        expect(formatTurnTokens(2769231)).toBe('2.77M')
        expect(formatTurnElapsed(64788)).toBe('01:05')
        expect(formatTurnElapsed(3661000)).toBe('01:01:01')
    })
})
