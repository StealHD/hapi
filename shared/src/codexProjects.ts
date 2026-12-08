import type { CodexProjectCatalog } from './schemas'

export type CodexProject = { id: string; name: string; root: string; position: number }

export function isCodexWorktreePath(path: string): boolean {
    return /(?:^|[\\/])\.codex[\\/]worktrees[\\/][^\\/]+[\\/][^\\/]+/.test(path)
}

// Codex's app-server normalizes absolute roots. Keep paths case-sensitive and
// never infer membership from a parent, a basename or the mere presence of Git.
function rootKey(path: string): string {
    return path.replace(/\/+$/, '') || '/'
}

export function indexCodexProjects(projects: CodexProjectCatalog['projects']) {
    const byId = new Map<string, CodexProject>()
    const byPath = new Map<string, CodexProject>()
    for (const [position, entry] of projects.entries()) {
        const roots = entry.roots.filter(root => !isCodexWorktreePath(root))
        if (!roots.length) continue
        const project = { id: entry.id, name: entry.name, root: roots[0]!, position }
        byId.set(entry.id, project)
        for (const root of roots) {
            const key = rootKey(root)
            if (!byPath.has(key)) byPath.set(key, project)
        }
    }
    return (cwd: string, projectId?: string): CodexProject | undefined => {
        if (isCodexWorktreePath(cwd)) return undefined
        // Older chats have no project ID. An explicit, removed ID must not
        // accidentally bind a chat to a new project reusing the same path.
        return projectId ? byId.get(projectId) : byPath.get(rootKey(cwd))
    }
}
