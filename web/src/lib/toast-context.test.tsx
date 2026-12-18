import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ToastProvider, useToast } from './toast-context'

afterEach(() => vi.useRealTimers())

it('replaces rapid Windows completion notices without swallowing actions or notifications for other chats', () => {
    vi.useFakeTimers()
    const view = renderHook(() => useToast(), { wrapper: ToastProvider })
    const ready = { title: 'ready', body: '', sessionId: 'pc', url: '', replaceGroup: 'windows-progress' }
    act(() => {
        view.result.current.addToast(ready)
        view.result.current.addToast({ ...ready, title: 'other', sessionId: 'sibling' })
        view.result.current.addToast({ ...ready, title: 'approval', replaceGroup: undefined })
        view.result.current.addToast({ ...ready, title: 'undo', action: { label: 'undo', onClick: vi.fn() } })
        vi.advanceTimersByTime(1000)
        view.result.current.addToast({ ...ready, title: 'latest', url: '/sessions/pc?pendingRequestId=test' })
    })
    expect(view.result.current.toasts.at(-1)?.url).toBe('/sessions/pc?pendingRequestId=test')
    expect(view.result.current.toasts.map(t => t.title)).toEqual(['other', 'approval', 'undo', 'latest'])
    act(() => vi.advanceTimersByTime(5000))
    expect(view.result.current.toasts.map(t => t.title)).toEqual(['latest'])
    act(() => vi.advanceTimersByTime(1000))
    expect(view.result.current.toasts).toEqual([])
    view.unmount()
})
