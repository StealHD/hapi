import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query-keys'
import type { Toast } from '@/lib/toast-context'
import type { Session } from '@/types/api'

// Observe the selected chat's existing cache only during this notice. A
// pause in SSE, an empty request map, or a queue ACK is not a receipt.
export function QuestionToastLifetime({ toast, remove }: { toast: Toast; remove: (id: string) => void }) {
    const client = useQueryClient()
    useEffect(() => {
        const id = new URLSearchParams(toast.url.split('?')[1]).get('pendingRequestId')
        if (!id?.startsWith('codex-async-question:') || toast.action) return
        const key = queryKeys.session(toast.sessionId)
        const check = () => {
            const session = client.getQueryData<{ session: Session }>(key)?.session
            const state = session?.agentState
            if (!session?.metadata?.codexDesktop?.projectIndex || state?.requests?.[id]) return
            const result = state?.completedRequests?.[id]
            if (result?.tool === 'request_user_input' && (result.status === 'resolved' || result.status === 'canceled')) {
                remove(toast.id)
            }
        }
        const unsubscribe = client.getQueryCache().subscribe(event => {
            if (event.type === 'updated' && event.query.queryKey[0] === key[0] && event.query.queryKey[1] === key[1]) check()
        })
        check()
        return unsubscribe
    }, [client, toast, remove])
    return null
}
