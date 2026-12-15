import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { usePwaScrollEdges } from './usePwaScrollEdges'

function Workspace({ enabled, route }: { enabled: boolean; route: string }) {
    const ref = usePwaScrollEdges(enabled, route)
    return <div ref={ref}>
        <div data-testid="list" className="app-scroll-y" />
        <div data-testid="form" className="project-scroll" />
        <div data-testid="unrelated" />
    </div>
}

describe('PWA scroll edges', () => {
    it('refreshes retained and restored ports independently, ignores pull-down, and leaves ordinary web alone', () => {
        const { getByTestId, rerender } = render(<Workspace enabled route="/sessions" />)
        const list = getByTestId('list')
        const form = getByTestId('form')
        const other = getByTestId('unrelated')
        const attribute = 'data-pwa-past-top'
        fireEvent.scroll(list, { target: { scrollTop: -22 } })
        expect(list).not.toHaveAttribute(attribute)
        fireEvent.scroll(list, { target: { scrollTop: 45 } })
        fireEvent.scroll(other, { target: { scrollTop: 14 } })
        expect(list).toHaveAttribute(attribute)
        expect(other).not.toHaveAttribute(attribute)
        expect(form).not.toHaveAttribute(attribute)
        list.scrollTop = 0
        form.scrollTop = 90
        rerender(<Workspace enabled route="/sessions/new" />)
        expect(list).not.toHaveAttribute(attribute)
        expect(form).toHaveAttribute(attribute)
        form.scrollTop = 0
        fireEvent(window, new Event('pageshow'))
        expect(form).not.toHaveAttribute(attribute)
        fireEvent.scroll(list, { target: { scrollTop: 44 } })
        rerender(<Workspace enabled={false} route="/sessions" />)
        expect(list).not.toHaveAttribute(attribute)
        fireEvent.scroll(form, { target: { scrollTop: 44 } })
        expect(form).not.toHaveAttribute(attribute)
    })
})
