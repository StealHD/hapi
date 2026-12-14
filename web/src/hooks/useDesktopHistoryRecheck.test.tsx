import { act, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import type { Session } from '@/types/api'
import { inactiveSessionCanResume } from '@/lib/sessionResume'
import { useDesktopHistoryRecheck } from './useDesktopHistoryRecheck'

const desktop = { home: 'a'.repeat(64), createdAt: 1, updatedAt: 2 }

function chat(metadata: Partial<NonNullable<Session['metadata']>> = {}, active = false) {
    return {
        id: 'desktop', active,
        metadata: {
            path: '/work', host: 'Mac', flavor: 'codex', codexSessionId: 'thread',
            conversationHistoryDiverged: true, codexDesktop: desktop, ...metadata
        }
    } as Session
}

function setup() {
    const watchCodexDesktop = vi.fn(async () => {})
    const api = { watchCodexDesktop } as unknown as ApiClient
    const session = vi.fn(async () => {})
    const messages = vi.fn(async () => {})
    const mount = (initialProps = chat()) => renderHook(
        (value: Session) => useDesktopHistoryRecheck(api, value.id, value, session, messages),
        { initialProps, wrapper: StrictMode },
    )
    return { watchCodexDesktop, session, messages, mount }
}

afterEach(() => vi.restoreAllMocks())

describe('desktop history recheck', () => {
    it('waits for the selected chat to become visible and joins an in-flight recheck on remount', async () => {
        const { mount, watchCodexDesktop, session, messages } = setup()
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        let finish!: () => void
        watchCodexDesktop.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
        const first = mount()
        expect(watchCodexDesktop).not.toHaveBeenCalled()
        hidden.mockReturnValue(false)
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(first.result.current).toBe('checking')
        first.unmount()

        const second = mount()
        second.rerender(chat({ conversationHistoryDiverged: false }))
        second.rerender(chat({ conversationHistoryDiverged: false }, true))
        expect(second.result.current).toBe('checking')
        expect(watchCodexDesktop).toHaveBeenCalledExactlyOnceWith('desktop', { recheck: true })
        expect(session).not.toHaveBeenCalled()

        await act(async () => { finish() })
        expect(session).toHaveBeenCalledOnce()
        expect(messages).toHaveBeenCalledOnce()
        expect(second.result.current).toBeNull()
        second.rerender(chat({ conversationHistoryDiverged: false }))
        expect(second.result.current).toBeNull()
    })

    it('does not join the same session id from another authenticated client', async () => {
        const owner = setup()
        const member = setup()
        const first = owner.mount()
        const second = member.mount()
        await waitFor(() => expect(first.result.current).toBe('readOnly'))
        await waitFor(() => expect(second.result.current).toBe('readOnly'))
        expect(owner.watchCodexDesktop).toHaveBeenCalledOnce()
        expect(member.watchCodexDesktop).toHaveBeenCalledOnce()
    })

    it('stays read-only after rejection until the user reopens the chat, even across metadata updates', async () => {
        const { mount, watchCodexDesktop, session, messages } = setup()
        watchCodexDesktop.mockRejectedValue(new Error('offline'))
        const view = mount()
        await waitFor(() => expect(view.result.current).toBe('readOnly'))
        expect(inactiveSessionCanResume(chat(), 20)).toBe(false)
        view.rerender(chat({ codexDesktop: { ...desktop, updatedAt: 10 } }))
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(watchCodexDesktop).toHaveBeenCalledOnce()
        expect(session).not.toHaveBeenCalled()
        expect(messages).not.toHaveBeenCalled()
        view.rerender({ ...chat({ codexDesktop: undefined }), id: 'another' })
        expect(view.result.current).toBeNull()
        view.rerender(chat())
        await waitFor(() => expect(view.result.current).toBe('readOnly'))
        expect(watchCodexDesktop).toHaveBeenCalledTimes(2)
    })

    it('requires a refreshed session without divergence before unlocking writes', async () => {
        const { mount, session, messages } = setup()
        const view = mount()
        await waitFor(() => expect(view.result.current).toBe('readOnly'))
        expect(session).toHaveBeenCalledOnce()
        expect(messages).toHaveBeenCalledOnce()
        view.rerender(chat({ conversationHistoryDiverged: false }, true))
        expect(view.result.current).toBeNull()
    })

    it.each([
        ['active', chat({}, true)],
        ['archived', chat({ lifecycleState: 'archived' })],
        ['missing', chat({ codexDesktop: { ...desktop, missing: true } })],
        ['project index', chat({ codexDesktop: { ...desktop, projectIndex: true } })],
        ['blocked', chat({ codexDesktopHistoryBlocked: true })],
        ['attached', chat({ codexRuntime: { kind: 'attached', bindingId: 'other', state: 'history-changed' } })],
        ['other flavor', chat({ flavor: 'claude' })],
        ['ordinary desktop', chat({ conversationHistoryDiverged: false })],
        ['ordinary Codex', chat({ codexDesktop: undefined })],
    ] as const)('never requests verification for %s', (_, value) => {
        const { mount, watchCodexDesktop } = setup()
        mount(value)
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(watchCodexDesktop).not.toHaveBeenCalled()
    })
})
