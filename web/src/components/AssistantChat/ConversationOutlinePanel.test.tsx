import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'
import type { SessionOutlineItem, SessionOutlineResponse } from '@hapi/protocol/apiTypes'
import type { ApiClient } from '@/api/client'
import { I18nProvider } from '@/lib/i18n-context'
import { ConversationOutlinePanel } from './ConversationOutlinePanel'

function prompt(seq: number, label: string): SessionOutlineItem {
    return { messageId: 'message-' + seq, seq, createdAt: 1000, invokedAt: seq * 1000, label }
}

function page(items: SessionOutlineItem[], hasMore = false, epoch = 1, reset = false): SessionOutlineResponse {
    return {
        items,
        page: { epoch, reset, hasMore, nextBeforeAt: items[0]?.invokedAt ?? null, nextBeforeSeq: items[0]?.seq ?? null }
    }
}

const latest = [prompt(1199, 'Implement the panel'), prompt(1200, 'Second user prompt')]

function renderPanel(
    getSessionOutline: ApiClient['getSessionOutline'] = async () => page(latest),
    onSelect = vi.fn(async (_item: SessionOutlineItem, _signal: AbortSignal) => true)
) {
    const client = new QueryClient()
    const onClose = vi.fn()
    const api = { getSessionOutline } as ApiClient
    const view = (sessionId = 'outline-session') => (
        <QueryClientProvider client={client}>
            <I18nProvider>
                <ConversationOutlinePanel api={api} sessionId={sessionId}
                    onSelect={onSelect} onClose={onClose} />
            </I18nProvider>
        </QueryClientProvider>
    )
    const result = render(view())
    return { ...result, onSelect, onClose, switchSession: (id: string) => result.rerender(view(id)) }
}

describe('independent conversation outline', () => {
    it('starts at the latest prompt, shows invocation times and keeps newer rows after loading history', async () => {
        const get = vi.fn<ApiClient['getSessionOutline']>().mockResolvedValueOnce(page(latest, true))
            .mockResolvedValueOnce(page([prompt(1, 'First question'), latest[0]!]))
        const { container } = renderPanel(get)
        const list = container.querySelector('.app-scroll-y') as HTMLElement
        Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 2_000 })
        await screen.findByText('Second user prompt')
        expect(list.scrollTop).toBe(2_000)
        expect(container.querySelector('time')).toHaveAttribute('dateTime', new Date(latest[0]!.invokedAt!).toISOString())
        expect(container.querySelector('time')).toHaveAttribute('title')
        expect(screen.queryByText('User')).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
        await screen.findByText('First question')
        expect(get.mock.calls[1]?.[1]).toEqual({ q: '', limit: 60, beforeAt: 1199000, beforeSeq: 1199, epoch: 1 })
        expect(Array.from(container.querySelectorAll('[data-outline-id]'), node => node.id || node.getAttribute('data-outline-id')))
            .toEqual(['message-1', 'message-1199', 'message-1200'])
        expect(screen.queryByRole('button', { name: 'Load earlier' })).toBeNull()
    })

    it('queries the whole session and never refilters by the shortened labels', async () => {
        const get = vi.fn<ApiClient['getSessionOutline']>().mockResolvedValueOnce(page(latest))
            .mockResolvedValueOnce(page([prompt(77, 'Only the start of a long prompt…')], true))
            .mockResolvedValueOnce(page([prompt(4, 'Older hit')]))
            .mockResolvedValueOnce(page([]))
        renderPanel(get)
        await screen.findByText('Implement the panel')
        const search = screen.getByRole('searchbox', { name: 'Search outline items' })
        expect(search).toHaveAttribute('placeholder', 'Search outline')
        fireEvent.change(search, { target: { value: 'tail' } })
        fireEvent.change(search, { target: { value: '*keyword? ' } })
        await screen.findByText('Only the start of a long prompt…')
        expect(screen.queryByText('Implement the panel')).toBeNull()
        expect(get.mock.calls[1]?.[1]).toEqual({ limit: 60, q: '*keyword?' })
        expect(screen.getByText('1+ matching prompts')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
        await screen.findByText('Older hit')
        expect(get.mock.calls[2]?.[1]).toMatchObject({ q: '*keyword?', beforeSeq: 77 })
        expect(screen.getByText('2 matching prompts')).toBeInTheDocument()
        fireEvent.change(search, { target: { value: 'missing' } })
        await screen.findByText('No matching outline items')
        expect(screen.queryByText('Older hit')).toBeNull()
    })

    it('does not mix reset pages, stale sessions or network failures with an empty outline', async () => {
        let resolve!: (result: SessionOutlineResponse) => void
        const get = vi.fn<ApiClient['getSessionOutline']>().mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValueOnce(page(latest, true))
            .mockResolvedValueOnce(page([prompt(1, 'Fresh epoch')], true, 2, true))
            .mockImplementationOnce(async () => new Promise(done => { resolve = done }))
            .mockResolvedValueOnce(page([]))
        const { switchSession, onClose } = renderPanel(get)
        await screen.findByText('Could not load the outline')
        expect(screen.queryByText('No prompts in this session')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        await screen.findByText('Implement the panel')
        fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
        await screen.findByText('Fresh epoch')
        expect(screen.queryByText('Second user prompt')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Load earlier' }))
        await waitFor(() => expect(get).toHaveBeenCalledTimes(4))
        switchSession('other')
        await screen.findByText('No prompts in this session')
        expect(get.mock.calls[3]?.[2]?.aborted).toBe(true)
        await act(async () => resolve(page(latest)))
        expect(screen.queryByText('Second user prompt')).toBeNull()
        const close = screen.getByRole('button', { name: 'Close' })
        expect(close).toHaveClass('border', 'rounded-md', 'h-9', 'w-9')
        fireEvent.click(close)
        expect(onClose).toHaveBeenCalledOnce()
    })

    it('keeps the panel and retry action until the target is actually located', async () => {
        const onSelect = vi.fn(async (_item: SessionOutlineItem, _signal: AbortSignal) => true).mockResolvedValueOnce(false)
        const { onClose } = renderPanel(undefined, onSelect)
        fireEvent.click(await screen.findByText('Second user prompt'))
        await screen.findByText('Could not locate this message')
        expect(onClose).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
        await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
        expect(onSelect.mock.calls.map(args => args[0].messageId)).toEqual(['message-1200', 'message-1200'])
    })
})
