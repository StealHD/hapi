import { useMemo, useState } from 'react'
import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { ApiClient } from '@/api/client'
import { useMessages } from '@/hooks/queries/useMessages'
import { normalizeDecryptedMessage } from '@/chat/normalize'
import { reduceChatBlocks } from '@/chat/reducer'
import { buildVisibleChatBlocks } from '@/chat/toolGroups'
import { useHappyRuntime } from '@/lib/assistant-runtime'
import { clearMessageWindow, getMessageWindowState } from '@/lib/message-window-store'
import { I18nProvider } from '@/lib/i18n-context'
import type { DecryptedMessage, Session } from '@/types/api'
import { HappyThread } from './HappyThread'

const id = 'outline-context-window'
const session = { id, active: true, thinking: false, metadata: { flavor: 'codex' } } as Session
function Harness({ api }: { api: ApiClient }) {
    const [open, setOpen] = useState(false)
    const state = useMessages(api, id)
    const blocks = useMemo(() => {
        const messages = state.messages.map(normalizeDecryptedMessage).filter(m => m !== null)
        return buildVisibleChatBlocks(reduceChatBlocks(messages, null).blocks, { hasMoreMessages: state.hasMore })
    }, [state.hasMore, state.messages])
    const runtime = useHappyRuntime({
        session, blocks, messagesVersion: state.messagesVersion, historyVersion: state.historyVersion,
        viewMode: state.viewMode, isSending: false, onSendMessage: () => {}, onAbort: async () => {}
    })
    return <AssistantRuntimeProvider runtime={runtime}>
        <button onClick={() => setOpen(true)}>Open outline</button>
        <HappyThread api={api} session={session} sessionId={id} metadata={null} disabled={false}
            onRefresh={() => {}} onViewModeChange={state.setViewMode} isSyncingTail={state.isSyncingTail}
            messagesWarning={state.warning} hasMoreMessages={state.hasMore} isLoadingMoreMessages={state.isLoadingMore}
            onLoadMore={state.loadMore} onCancelLoadMore={state.cancelLoadMore} unseenCount={0}
            rawMessagesCount={state.messages.length} normalizedMessagesCount={blocks.length}
            messagesVersion={state.messagesVersion} historyVersion={state.historyVersion} forceScrollToken={0}
            outlineOpen={open} onOutlineOpenChange={setOpen} onLoadMessageContext={state.loadMessageContext} />
    </AssistantRuntimeProvider>
}

it('leaves the normal first screen alone and jumps to an older prompt through a single bounded context', async () => {
    const row = (seq: number, text: string): DecryptedMessage => ({
        id: 'raw-' + seq, seq, localId: null, createdAt: seq, invokedAt: seq,
        content: { role: 'user', content: { type: 'text', text } }
    })
    const head = row(1200, 'Latest in body')
    const older = row(2, 'Older in body')
    const page = { epoch: 1, reset: false, hasMore: false, nextBeforeAt: 1200, nextBeforeSeq: 1200,
        snapshotHeadSeq: 1200, snapshotHeadAt: 1200, nextAfterAt: null, nextAfterSeq: null }
    const getMessages = vi.fn(async () => ({ messages: [head], page: { ...page, direction: 'latest', limit: 200 } }))
    const getSessionOutline = vi.fn(async () => ({
        items: [{ messageId: older.id, seq: older.seq, createdAt: 2, invokedAt: 2, label: 'Locate older prompt' }], page
    }))
    const getMessageContext = vi.fn(async () => ({
        targetMessageId: older.id, messages: [older], page: { ...page, nextBeforeAt: 2, nextBeforeSeq: 2 }
    }))
    const api = {
        getMessages, getSessionOutline, getMessageContext, getMachines: async () => ({ machines: [] }),
        getHubSettings: async () => ({}), getFeatures: async () => ({})
    } as unknown as ApiClient
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo')
    const scrollTo = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo })
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
    try {
        const view = render(<QueryClientProvider client={client}>
            <I18nProvider><Harness api={api} /></I18nProvider>
        </QueryClientProvider>)
        await screen.findByText('Latest in body')
        expect(getSessionOutline).not.toHaveBeenCalled()
        fireEvent.click(screen.getByText('Open outline'))
        const item = await screen.findByText('Locate older prompt')
        expect(getMessageContext).not.toHaveBeenCalled()
        expect(getMessageWindowState(id).messages).toEqual([head])
        fireEvent.click(item)
        await screen.findByText('Older in body')
        await waitFor(() => expect(screen.queryByRole('complementary')).toBeNull())
        expect(getMessageContext).toHaveBeenCalledExactlyOnceWith(id, 'raw-2')
        expect(getMessages).toHaveBeenCalledOnce()
        expect(document.getElementById('hapi-message-user-text:raw-2')).toBeInTheDocument()
        expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
        expect(getMessageWindowState(id).viewMode).toBe('history')
        view.unmount()
    } finally {
        if (original) Object.defineProperty(HTMLElement.prototype, 'scrollTo', original)
        else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo')
        vi.unstubAllGlobals()
        client.clear()
        clearMessageWindow(id)
    }
})
