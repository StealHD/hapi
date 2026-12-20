import { act, render } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { queryKeys } from '@/lib/query-keys'
import { QuestionToastLifetime } from './QuestionToastLifetime'

const request = 'codex-async-question:test'
const toast = { id: 'notice', title: 'question', body: '', sessionId: 'win',
    url: '/sessions/win?pendingRequestId=' + encodeURIComponent(request) }
function fixture() {
    const client = new QueryClient()
    const remove = vi.fn()
    const set = (sid: string, id: string, status: string, project = true, pending = false) => {
        client.setQueryData(queryKeys.session(sid), { session: { metadata: { codexDesktop: { projectIndex: project } },
            agentState: { requests: pending ? { [id]: { desktopAnswer: 'queued' } } : {},
                completedRequests: { [id]: { tool: 'request_user_input', status } } } } })
    }
    const start = () => render(<QueryClientProvider client={client}>
        <QuestionToastLifetime toast={toast} remove={remove} />
    </QueryClientProvider>)
    return { client, remove, set, start }
}

it('retires only the exact Windows question after a terminal receipt, and releases the cache listener', () => {
    const { client, remove, set, start } = fixture()
    const view = start()
    act(() => {
        set('other', request, 'resolved')
        set('win', 'sibling', 'resolved')
        set('win', request, 'resolved', false)
        set('win', request, 'resolved', true, true)
        set('win', request, 'queued')
    })
    expect(remove).not.toHaveBeenCalled()
    act(() => set('win', request, 'resolved'))
    expect(remove).toHaveBeenCalledExactlyOnceWith('notice')
    view.unmount()
    set('win', request, 'canceled')
    expect(remove).toHaveBeenCalledOnce()
    client.clear()
})

it('drops a late notification for a question already settled in the cache', () => {
    const { set, start, remove, client } = fixture()
    set('win', request, 'resolved')
    const view = start()
    expect(remove).toHaveBeenCalledExactlyOnceWith('notice')
    view.unmount()
    client.clear()
})
