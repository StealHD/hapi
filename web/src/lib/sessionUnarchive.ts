import type { SessionSummary } from '@/types/api'
import type { ToastContextValue } from './toast-context'
import type { I18nContextValue } from './use-translation'

export function isArchivedSession(session: Pick<SessionSummary, 'active' | 'metadata'>): boolean {
    return !session.active && session.metadata?.lifecycleState === 'archived'
}

// A list row may disappear as soon as the server broadcasts its new state.
// Keep confirmation outside the row, without opening the chat or its agent.
export function unarchiveAction(
    unarchive: () => Promise<void>,
    title: string,
    addToast: ToastContextValue['addToast'],
    t: I18nContextValue['t']
) {
    return async () => {
        try {
            await unarchive()
            addToast({ title: t('session.unarchived.title'), body: title, sessionId: '', url: '' })
        } catch {
            addToast({ title: t('session.unarchived.error'), body: title, sessionId: '', url: '' })
        }
    }
}
