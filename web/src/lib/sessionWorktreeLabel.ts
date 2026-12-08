import type { SessionSummary } from '@/types/api'
import { isCodexWorktreePath } from '@hapi/protocol'

// Desktop indexes these as ordinary cwd paths. HAPI-created worktrees carry
// explicit metadata and already group under their parent project.
export function isCodexWorktreeSession(session: Pick<SessionSummary, 'metadata'>): boolean {
    const meta = session.metadata
    if (!meta || meta.worktree || (meta.flavor !== 'codex' && !meta.codexDesktop)) return false
    return isCodexWorktreePath(meta.path)
}

/** Short worktree name for session list / mention tooltips. */
export function getWorktreeSessionLabel(session: SessionSummary): string | null {
    const worktree = session.metadata?.worktree
    if (!worktree) {
        return null
    }

    const name = worktree.name.trim()
    if (name) {
        return name
    }

    const path = (worktree.worktreePath ?? session.metadata?.path ?? '').replace(/[\\/]+$/, '')
    const parts = path.split(/[\\/]+/).filter(Boolean)
    return parts.at(-1) ?? null
}
