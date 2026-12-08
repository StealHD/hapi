import { useMemo } from 'react'
import type { SessionSummary } from '@/types/api'
import { isCodexWorktreeSession } from '@/lib/sessionWorktreeLabel'
import { useShowCodexWorktrees } from './useSessionListView'

export function useDirectorySuggestions(
    machineId: string | null,
    sessions: readonly Pick<SessionSummary, 'metadata'>[],
    recentPaths: string[]
): string[] {
    const showCodexWorktrees = useShowCodexWorktrees()
    return useMemo(() => {
        // Keep directories explicitly chosen by the user in recentPaths.
        const machineSessions = sessions.filter(session =>
            (!machineId || session.metadata?.machineId === machineId)
            && (showCodexWorktrees || !isCodexWorktreeSession(session))
        )

        const sessionPaths = machineSessions
            .map((session) => session.metadata?.codexProject?.root ?? session.metadata?.path)
            .filter((path): path is string => Boolean(path))

        const worktreePaths = machineSessions
            .map((session) => session.metadata?.worktree?.basePath)
            .filter((path): path is string => Boolean(path))

        const dedupedRecent = [...new Set(recentPaths)]
        const recentSet = new Set(dedupedRecent)

        const otherPaths = [...new Set([...sessionPaths, ...worktreePaths])]
            .filter((path) => !recentSet.has(path))
            .sort((a, b) => a.localeCompare(b))

        return [...dedupedRecent, ...otherPaths]
    }, [machineId, sessions, recentPaths, showCodexWorktrees])
}
