import { realpath } from 'node:fs/promises'
import { win32 } from 'node:path'
import { indexCodexProjects, projectInWorkspace, projectPathKey } from '@hapi/protocol'
import type { CodexProjectCatalog } from '@hapi/protocol/schemas'
import type { CodexAppServerClient } from '@/codex/codexAppServerClient'
import { projectHomeKey, selectedProjectHome, usesWindowsProjectWorkspace } from './projectPreferences'

// A pre-existing project-sync preference grants no access to existing chats.
// Verify the Hub, account and selected home again before any native dispatch.
export function windowsDesktopPilot(token?: string, expectedHome?: string): boolean {
    if (!usesWindowsProjectWorkspace()) return false
    const home = selectedProjectHome(token, true)
    return !!home && (!expectedHome || home === expectedHome)
}

export type WindowsDesktopSource = { home: string; binary: string }

export function validateWindowsSource(source: WindowsDesktopSource, token: string | undefined, homeKey: string) {
    if (!windowsDesktopPilot(token, source.home) || !win32.isAbsolute(source.binary) || !/^[a-z]:[\\/].+\.exe$/i.test(source.binary)
        || projectHomeKey(source.home) !== homeKey) {
        throw new Error('Windows Codex project source changed')
    }
}

/** Never send a valid thread ID or input. Only positive schema/ID rejection
 * proves the handler exists. Transport and permission failures fail closed. */
export async function supportsWindowsControl(client: Pick<CodexAppServerClient, 'request'>): Promise<boolean> {
    for (const method of ['thread/resume', 'thread/read', 'thread/turns/list', 'thread/queue/list', 'thread/queue/add',
        'thread/queue/update', 'thread/queue/delete', 'thread/queue/start', 'turn/steer', 'thread/settings/update']) {
        try {
            await client.request(method, { threadId: '__hapi_invalid_thread__' })
            // A generic success for this deliberately invalid ID proves nothing.
            return false
        } catch (error) {
            const message = error instanceof Error ? error.message : ''
            if (/method not found|unknown (?:method|variant)|unsupported|not supported|timed out|disconnect/i.test(message)
                || !/invalid (?:params|session id|thread|uuid|length|value)|missing field|thread (?:id )?not found|invalid digit|invalid character|failed to parse thread/i.test(message)) return false
        }
    }
    return true
}

/** Match both the named project and its canonical roots. A junction below
 * a valid project cannot silently grant access outside that project. */
export async function assertWindowsProject(
    cwd: string, projectId: string | undefined, projects: CodexProjectCatalog['projects'],
    canonical: (path: string) => Promise<string> = realpath
): Promise<void> {
    const project = indexCodexProjects(projects)(cwd, projectId)
    if (project) {
        const actual = await canonical(cwd)
        for (const root of projects[project.position]!.roots) {
            if (!projectInWorkspace(cwd, [root])) continue
            const resolved = await canonical(root)
            if (projectInWorkspace(actual, [resolved]) && projectPathKey(actual) === projectPathKey(cwd)) return
        }
    }
    throw new Error('Windows Codex project is outside authorized roots')
}
