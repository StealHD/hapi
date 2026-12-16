import { useCallback, useState } from 'react'
import { accountStorage } from '@/lib/accountStorage'

// Goal is a composer choice, not a third value on the collaboration-mode wire.
// Only the next objective is a command. Later turns must not replace that goal.
export type GoalChoice = 'objective' | 'followup' | null

export function goalInputError(text: string, attachments: boolean, scheduled: boolean) {
    if (attachments || scheduled) return 'composer.goal.textOnly'
    const value = text.trim()
    if (/^(pause|resume|clear)$/i.test(value)) return 'composer.goal.reserved'
    if (Array.from(value.replace(/^\/goal\s+/i, '')).length > 4000) return 'composer.goal.tooLong'
    return null
}

export function goalMessage(text: string) {
    const value = text.trim()
    if (!value || value.startsWith('/')) {
        const objective = /^\/goal\s+([\s\S]+)$/i.exec(value)?.[1]
        return { text, setsGoal: Boolean(objective && !/^(pause|resume|clear)$/i.test(objective)) }
    }
    return { text: '/goal ' + value, setsGoal: true }
}

// SessionChat is keyed by session ID. Persist the selection across a trip to
// Files, but never persist a prompt or share selection between users or tabs.
export function useGoalChoice(sessionId: string, enabled: boolean) {
    const key = 'hapi.goal-input:' + sessionId
    const [choice, setChoice] = useState<GoalChoice>(() => {
        try {
            const stored = accountStorage(sessionStorage).getItem(key)
            return stored === 'objective' || stored === 'followup' ? stored : null
        } catch { return null }
    })
    const select = useCallback((next: GoalChoice) => {
        setChoice(next)
        try {
            const storage = accountStorage(sessionStorage)
            if (next) storage.setItem(key, next)
            else storage.removeItem(key)
        } catch { /* In-memory selection still works. */ }
    }, [key])
    return [enabled ? choice : null, select] as const
}
