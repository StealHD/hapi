import { act, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type ApiClient } from '@/api/client'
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
    it('keeps the same Windows editor through worker release but drops it on a binding or capability change', async () => {
        const { watchCodexDesktop, session, messages } = setup()
        const api = { watchCodexDesktop } as unknown as ApiClient
        const value = chat({ conversationHistoryDiverged: false, codexDesktop: { ...desktop, projectIndex: true } }, true)
        const inactive = { ...value, active: false }
        const view = renderHook(({ row, allowed }) => useDesktopHistoryRecheck(
            api, row.id, row, session, messages, true, false, allowed), { initialProps: { row: value, allowed: true } })
        expect(view.result.current.keepProjectChat).toBe(true)
        view.rerender({ row: inactive, allowed: true })
        expect(view.result.current.keepProjectChat).toBe(true)
        expect(view.result.current.opening).toBe(true)
        await waitFor(() => expect(messages).toHaveBeenCalled())
        expect(watchCodexDesktop).toHaveBeenCalledExactlyOnceWith(value.id)
        view.rerender({ row: value, allowed: true })
        expect(view.result.current.keepProjectChat).toBe(true)
        view.rerender({ row: value, allowed: false })
        expect(view.result.current.keepProjectChat).toBe(false)
        view.rerender({ row: value, allowed: true })
        view.rerender({ row: { ...inactive, id: 'new-history' }, allowed: true })
        expect(view.result.current.keepProjectChat).toBe(false)
        view.unmount()
    })

    it('only opens the original project after live Windows capability negotiation', async () => {
        const { watchCodexDesktop, session, messages } = setup()
        const api = { watchCodexDesktop } as unknown as ApiClient
        const value = chat({ conversationHistoryDiverged: false, codexDesktop: { ...desktop, projectIndex: true } })
        const view = renderHook((enabled: boolean) => useDesktopHistoryRecheck(
            api, value.id, value, session, messages, true, false, enabled), { initialProps: false, wrapper: StrictMode })
        expect(inactiveSessionCanResume(value, 0)).toBe(false)
        expect(watchCodexDesktop).not.toHaveBeenCalled()
        view.rerender(true)
        expect(inactiveSessionCanResume(value, 0, undefined, true)).toBe(true)
        await waitFor(() => expect(messages).toHaveBeenCalled())
        expect(watchCodexDesktop).toHaveBeenCalledExactlyOnceWith(value.id)
        view.rerender(false)
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(watchCodexDesktop).toHaveBeenCalledTimes(1)
        view.unmount()
    })

    it('does not turn unarchive into a desktop open, but opens normally on the next visit', () => {
        const { mount, watchCodexDesktop } = setup()
        const restored = chat({ conversationHistoryDiverged: false })
        const archived = chat({ conversationHistoryDiverged: false, lifecycleState: 'archived' })
        const view = mount(archived)
        expect(inactiveSessionCanResume(archived, 2)).toBe(false)
        view.rerender(restored)
        expect(view.result.current.status).toBeNull()
        expect(view.result.current.opening).toBe(false)
        expect(inactiveSessionCanResume(restored, 2)).toBe(true)
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(watchCodexDesktop).not.toHaveBeenCalled()
        view.rerender({ ...chat({ codexDesktop: undefined }), id: 'other' })
        view.rerender(restored)
        expect(watchCodexDesktop).toHaveBeenCalledExactlyOnceWith('desktop')
        view.unmount()
    })

    it('resumes normal tracking after an explicit reconnect from a restored archive', () => {
        const { mount, watchCodexDesktop } = setup()
        const view = mount(chat({ conversationHistoryDiverged: false, lifecycleState: 'archived' }))
        view.rerender(chat({ conversationHistoryDiverged: false }))
        view.rerender(chat({ conversationHistoryDiverged: false }, true))
        expect(view.result.current.archiveView).toBe(false)
        expect(watchCodexDesktop).not.toHaveBeenCalled()
        view.rerender(chat({ conversationHistoryDiverged: false }))
        expect(watchCodexDesktop).toHaveBeenCalledExactlyOnceWith('desktop')
        view.unmount()
    })

    it('waits for the selected chat to become visible and joins an in-flight recheck on remount', async () => {
        const { mount, watchCodexDesktop, session, messages } = setup()
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
        let finish!: () => void
        watchCodexDesktop.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
        const first = mount()
        expect(watchCodexDesktop).not.toHaveBeenCalled()
        hidden.mockReturnValue(false)
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(first.result.current.status).toBe('checking')
        first.unmount()

        const second = mount()
        second.rerender(chat({ conversationHistoryDiverged: false }))
        second.rerender(chat({ conversationHistoryDiverged: false }, true))
        expect(second.result.current.status).toBe('checking')
        expect(watchCodexDesktop).toHaveBeenCalledExactlyOnceWith('desktop', { recheck: true })
        expect(session).not.toHaveBeenCalled()

        await act(async () => { finish() })
        expect(session).toHaveBeenCalledOnce()
        expect(messages).toHaveBeenCalledOnce()
        expect(second.result.current.status).toBeNull()
        second.rerender(chat({ conversationHistoryDiverged: false }))
        expect(second.result.current.status).toBe('connecting')
        expect(watchCodexDesktop).toHaveBeenLastCalledWith('desktop')
        second.unmount()
    })

    it('does not join the same session id from another authenticated client', async () => {
        const owner = setup()
        const member = setup()
        const first = owner.mount()
        const second = member.mount()
        await waitFor(() => expect(first.result.current.status).toBe('readOnly'))
        await waitFor(() => expect(second.result.current.status).toBe('readOnly'))
        expect(owner.watchCodexDesktop).toHaveBeenCalledOnce()
        expect(member.watchCodexDesktop).toHaveBeenCalledOnce()
    })

    it('stays read-only after rejection until the user reopens the chat, even across metadata updates', async () => {
        const { mount, watchCodexDesktop, session, messages } = setup()
        watchCodexDesktop.mockRejectedValue(new ApiError('changed', 409, 'desktop_control_unavailable'))
        const view = mount()
        await waitFor(() => expect(view.result.current.status).toBe('readOnly'))
        expect(inactiveSessionCanResume(chat(), 20)).toBe(false)
        view.rerender(chat({ codexDesktop: { ...desktop, updatedAt: 10 } }))
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(watchCodexDesktop).toHaveBeenCalledOnce()
        expect(session).toHaveBeenCalledOnce()
        expect(messages).not.toHaveBeenCalled()
        view.rerender({ ...chat({ codexDesktop: undefined }), id: 'another' })
        expect(view.result.current.status).toBeNull()
        view.rerender(chat())
        await waitFor(() => expect(view.result.current.status).toBe('readOnly'))
        expect(watchCodexDesktop).toHaveBeenCalledTimes(2)
    })

    it('requires a refreshed session without divergence before unlocking writes', async () => {
        const { mount, session, messages } = setup()
        const view = mount()
        await waitFor(() => expect(view.result.current.status).toBe('readOnly'))
        expect(session).toHaveBeenCalledOnce()
        expect(messages).toHaveBeenCalledOnce()
        view.rerender(chat({ conversationHistoryDiverged: false }, true))
        expect(view.result.current.status).toBeNull()
    })

    it('merges a runner and network recovery, then uses ordinary open after the freeze cleared', async () => {
        const { watchCodexDesktop, session, messages } = setup()
        watchCodexDesktop.mockRejectedValueOnce(new ApiError('offline', 503, 'rpc_target_missing'))
        let finish!: () => void
        watchCodexDesktop.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
        const api = { watchCodexDesktop } as unknown as ApiClient
        const view = renderHook(({ value, online }) => useDesktopHistoryRecheck(
            api, value.id, value, session, messages, online, !online
        ), { initialProps: { value: chat(), online: false } })
        await waitFor(() => expect(view.result.current.status).toBe('runnerUnavailable'))
        expect(session).toHaveBeenCalledOnce()
        expect(messages).not.toHaveBeenCalled()
        view.rerender({ value: chat({ conversationHistoryDiverged: false }), online: true })
        expect(view.result.current.status).toBe('reconnecting')
        expect(view.result.current.retry).toBeUndefined()
        view.rerender({ value: chat({ conversationHistoryDiverged: false }, true), online: true })
        expect(view.result.current.status).toBe('reconnecting')
        await act(async () => finish())
        expect(view.result.current.status).toBeNull()
        expect(watchCodexDesktop.mock.calls).toEqual([['desktop', { recheck: true }], ['desktop']])
        expect(session).toHaveBeenCalledTimes(2)
        expect(messages).toHaveBeenCalledOnce()
    })

    it('offers an explicit retry after an unconfirmed startup and never loops on a failed GET', async () => {
        const { mount, watchCodexDesktop, session, messages } = setup()
        watchCodexDesktop.mockRejectedValue(new ApiError('startup', 503, 'operation_unconfirmed'))
        session.mockRejectedValue(new Error('unreachable'))
        const view = mount(chat({ conversationHistoryDiverged: false }))
        await waitFor(() => expect(view.result.current.status).toBe('failed'))
        expect(session).toHaveBeenCalledOnce()
        act(() => { view.result.current.retry?.(); view.result.current.retry?.() })
        await waitFor(() => expect(view.result.current.status).toBe('failed'))
        expect(watchCodexDesktop.mock.calls).toEqual([['desktop'], ['desktop']])
        expect(session).toHaveBeenCalledTimes(2)
        expect(messages).not.toHaveBeenCalled()
    })

    it.each([
        ['active', chat({}, true)],
        ['archived', chat({ lifecycleState: 'archived' })],
        ['missing', chat({ codexDesktop: { ...desktop, missing: true } })],
        ['project index', chat({ codexDesktop: { ...desktop, projectIndex: true } })],
        ['blocked', chat({ codexDesktopHistoryBlocked: true })],
        ['attached', chat({ codexRuntime: { kind: 'attached', bindingId: 'other', state: 'history-changed' } })],
        ['other flavor', chat({ flavor: 'claude' })],
        ['active desktop', chat({ conversationHistoryDiverged: false }, true)],
        ['ordinary Codex', chat({ codexDesktop: undefined })],
    ] as const)('never requests verification for %s', (_, value) => {
        const { mount, watchCodexDesktop } = setup()
        mount(value)
        act(() => { document.dispatchEvent(new Event('visibilitychange')) })
        expect(watchCodexDesktop).not.toHaveBeenCalled()
    })
})
