import { realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { projectPathKey } from '@hapi/protocol'
import {
    basename,
    dirname,
    isAbsolute,
    join,
    relative,
    resolve,
    sep,
} from 'node:path'

export function normalizeWindowsDriveRoot(path: string): string {
    return /^[A-Za-z]:$/.test(path) ? `${path}\\` : path
}

function canonicalizeExistingPathSync(path: string): string {
    return normalizeWindowsDriveRoot(realpathSync.native(path))
}

function normalizeRoots(paths: readonly string[]): string[] {
    return Array.from(new Set(paths.map((path) => {
        try {
            return canonicalizeExistingPathSync(path)
        } catch {
            return normalizeWindowsDriveRoot(resolve(path))
        }
    })))
}

function isPathWithinRoot(path: string, root: string): boolean {
    const child = relative(root, path)
    return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
}

export type ProjectWorkspaceRoot = {
    directory: string
    realPath: string
}

/**
 * Browsing and spawning use the same canonical workspace roots. A Windows
 * member runner is scoped even when its project list and manual roots are empty.
 */
export class MachinePathPolicy {
    private readonly manualRoots: readonly string[]

    constructor(private readonly options: {
        workspaceRoots?: readonly string[]
        projectRoots?: () => readonly ProjectWorkspaceRoot[]
    } = {}) {
        this.manualRoots = normalizeRoots(options.workspaceRoots ?? [])
    }

    get workspaceRootsRestricted(): true | undefined {
        return this.options.projectRoots ? true : undefined
    }

    rootsForMetadata(): readonly string[] | undefined {
        if (!this.options.projectRoots) return this.options.workspaceRoots
        // Clients use the selected project paths. The runner checks their real
        // paths so an alias for a project root remains usable without widening it.
        const roots = new Map<string, string>()
        for (const path of this.options.workspaceRoots ?? []) roots.set(projectPathKey(path), path)
        for (const { directory } of this.options.projectRoots()) {
            const key = projectPathKey(directory)
            if (!roots.has(key)) roots.set(key, directory)
        }
        return [...roots.values()]
    }

    isRestricted(): boolean {
        return Boolean(this.workspaceRootsRestricted) || this.manualRoots.length > 0
    }

    isWithinManualRoots(path: string): boolean {
        return this.manualRoots.some(root => isPathWithinRoot(path, root))
    }

    isWithinSpawnRoots(path: string): boolean {
        return !this.isRestricted()
            || this.isWithinManualRoots(path)
            || (this.options.projectRoots?.().some(root => isPathWithinRoot(path, root.realPath)) ?? false)
    }

    isWithinBrowseRoots(path: string): boolean {
        return this.isWithinSpawnRoots(path)
    }

    async resolveForCheck(path: string): Promise<string> {
        const absolute = resolve(path)
        try {
            return normalizeWindowsDriveRoot(await realpath(absolute))
        } catch {
            const missing: string[] = []
            let cursor = absolute
            while (cursor !== dirname(cursor)) {
                missing.unshift(basename(cursor))
                cursor = dirname(cursor)
                try {
                    return join(normalizeWindowsDriveRoot(await realpath(cursor)), ...missing)
                } catch {
                    // Continue to the nearest existing ancestor. This resolves
                    // symlinks in the existing prefix before adding a missing tail.
                }
            }
            return normalizeWindowsDriveRoot(absolute)
        }
    }

    async allowsSpawn(path: string): Promise<boolean> {
        return this.isWithinSpawnRoots(await this.resolveForCheck(path))
    }

    async allowsBrowse(path: string): Promise<boolean> {
        return this.isWithinBrowseRoots(await this.resolveForCheck(path))
    }
}
