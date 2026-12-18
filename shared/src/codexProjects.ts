import type { CodexProjectCatalog, MachineMetadata, Metadata } from './schemas'
import { MACHINE_CAPABILITIES } from './runnerCapabilities'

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

// Keep projectIndex as the durable origin. Authorization is a live decision,
// never a flag copied into every stored session by the indexer.
export function supportsWindowsDesktop(
    machine: { active: boolean; metadata?: MachineMetadata | null } | undefined,
    home: string
): boolean {
    const m = machine?.metadata
    return !!machine?.active && m?.platform === 'win32' && m.workspaceRootsRestricted === true
        && m.projectIndexHome === home && m.codexProjects?.home === home
        && m.projectIndexStatus?.home === home && m.projectIndexStatus.state === 'ready'
        && !!m.capabilities?.includes(MACHINE_CAPABILITIES.CodexProjectIndex)
        && m.capabilities.includes(MACHINE_CAPABILITIES.WindowsCodexDesktop)
}

export function canOpenWindowsProject(
    machine: { id: string; active: boolean; metadata?: MachineMetadata | null } | undefined,
    meta: Metadata | null | undefined
): boolean {
    const d = meta?.codexDesktop
    const m = machine?.metadata
    if (!meta || !machine || !d?.projectIndex || d.missing || !m?.codexProjects || !supportsWindowsDesktop(machine, d.home)
        || machine.id !== meta.machineId || meta.flavor !== 'codex' || !meta.codexSessionId
        || meta.codexRuntime || meta.codexDesktopHistoryBlocked || meta.lifecycleState === 'archived'
        || !meta.path || !projectInWorkspace(meta.path, m.workspaceRoots ?? [])) return false
    const project = indexCodexProjects(m.codexProjects.projects)(meta.path, d.projectId)
    return !!project && projectInWorkspace(meta.path, m.codexProjects.projects[project.position]!.roots)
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
