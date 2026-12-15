import type { AgentState } from './schemas'
import { isObject } from './utils'

type Requests = NonNullable<AgentState['requests']>
const emptyRequests: Requests = Object.freeze({})

/** A shutdown cancellation is reversible. Only the owning Codex Runner
 * can explicitly expire a non-blocking question. */
export function isExpiredCodexQuestion(state: AgentState | null | undefined, requestId: string): boolean {
    const completed = state?.completedRequests?.[requestId]
    return requestId.startsWith('codex-async-question:') && completed?.tool === 'request_user_input'
        && completed.status === 'canceled' && completed.reason === 'expired' && completed.decision == null
        && isObject(completed.arguments) && completed.arguments.isBlocking === false
}

/** Old snapshots can contain both sides of the same request. Never let
 * a pending copy reinstate an expired question or hide a real approval. */
export function getPendingRequestMap(state: AgentState | null | undefined): Requests {
    const requests = state?.requests
    if (!requests || !state.completedRequests) return requests ?? emptyRequests
    let filtered: Requests | undefined
    for (const [id, request] of Object.entries(requests)) {
        const done = state.completedRequests[id]
        if (!id.startsWith('codex-async-question:') || request?.tool !== 'request_user_input'
            || !isObject(request.arguments) || request.arguments.isBlocking !== false
            || done?.tool !== 'request_user_input' || !isObject(done.arguments) || done.arguments.isBlocking !== false
            || !(isExpiredCodexQuestion(state, id) || done.status === 'resolved' || done.decision === 'denied')) continue
        filtered ??= { ...requests }
        delete filtered[id]
    }
    return filtered ?? requests
}

export function codexQuestionRequestId(threadId: string, questionItemId: string): string {
    return 'codex-async-question:' + JSON.stringify([threadId, questionItemId])
}

/** Match wire values against the original options. A free-form Other
 * selection has no answer until its note is present. */
export function isDesktopQuestionAnswer(values: readonly string[], options: readonly string[]): boolean {
    let hasAnswer = false
    for (const value of values) {
        if (options.includes(value)) hasAnswer = true
        else if (value.startsWith('user_note: ') && value.slice('user_note: '.length).trim()) hasAnswer = true
        else if (value !== 'None of the above') return false
    }
    return hasAnswer
}
