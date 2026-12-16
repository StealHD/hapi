import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '@/lib/i18n-context'
import { FileNotice } from './FileNotice'

vi.mock('@/hooks/useStandaloneDisplayMode', () => ({ useStandaloneDisplayMode: () => true }))

describe('PWA file notice', () => {
    afterEach(cleanup)
    it('keeps even short RPC diagnostics behind the details toggle and retries once', async () => {
        const detail = 'RPC handler not registered: demo:listDirectory'
        const retry = vi.fn(async () => undefined)
        render(<I18nProvider><FileNotice kind="directory" detail={detail} retry={retry} /></I18nProvider>)
        expect(screen.getByRole('alert')).toHaveTextContent('Unable to load this folder')
        expect(screen.queryByText(/RPC handler/)).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'View details' }))
        expect(screen.getByText(detail)).toBeVisible()
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        expect(retry).toHaveBeenCalledTimes(1)
        expect(await screen.findByRole('button', { name: 'View details' })).toBeVisible()
        expect(screen.queryByText(/RPC handler/)).toBeNull()
    })

    it('uses host status without treating a missing handler as a disconnected device', () => {
        render(<I18nProvider><FileNotice kind="diff" offline detail="unknown" retry={async () => {}} /></I18nProvider>)
        expect(screen.getByRole('alert')).toHaveTextContent('Host offline')
    })
})
