import type { CodexProjectCatalog, MachineMetadata } from './schemas'

export type CodexProject = { id: string; name: string; root: string; position: number }

export function isCodexWorktreePath(path: string): boolean {
    return /(?:^|[\\/])\.codex[\\/]worktrees[\\/][^\\/]+[\\/][^\\/]+/.test(path)
}

// A project ID is authoritative. Older threads use the exact native root.
export function projectPathKey(path: string): string {
    if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) {
        return path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    }
    return path.replace(/\/+$/, '') || '/'
}

export function projectInWorkspace(path: string, roots: readonly string[]): boolean {
    const dir = projectPathKey(path)
    return roots.some(value => {
        const root = projectPathKey(value)
        return dir === root || dir.startsWith(root.endsWith('/') ? root : root + '/')
    })
}

/** Client-side directory eligibility. The runner also verifies the real path. */
export function workspaceAllowsDirectory(
    metadata: Pick<MachineMetadata, 'workspaceRoots' | 'workspaceRootsRestricted'> | null | undefined,
    directory: string
): boolean {
    const roots = metadata?.workspaceRoots ?? []
    if (roots.length === 0 && !metadata?.workspaceRootsRestricted) return true
    return projectInWorkspace(directory, roots)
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
            const key = projectPathKey(root)
            if (!byPath.has(key)) byPath.set(key, project)
        }
    }
    return (cwd: string, projectId?: string): CodexProject | undefined => {
        if (isCodexWorktreePath(cwd)) return undefined
        // Older chats have no project ID. An explicit, removed ID must not
        // accidentally bind a chat to a new project reusing the same path.
        return projectId ? byId.get(projectId) : byPath.get(projectPathKey(cwd))
    }
}
