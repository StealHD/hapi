import { execFile } from 'node:child_process'
import { accessSync, constants, opendirSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { DISCLAIM_RESPONSIBILITY_ENV } from './disclaimExec'

const execute = promisify(execFile)
const usage = 'Choose a project with --workspace-root <absolute directory> on this Mac.'

// The installer must not touch a protected path itself. stat alone also does
// not prove the final Runner can enumerate a directory.
export function macWorkspaceArgs(args: string[], platform = process.platform): string[] {
    if (args.length && platform !== 'darwin') throw new Error('Unexpected install or update arguments')
    const roots = new Set<string>()
    for (let i = 0; i < args.length; i++) {
        const flag = args[i]!
        const path = flag === '--workspace-root' ? args[++i]
            : flag.startsWith('--workspace-root=') ? flag.slice('--workspace-root='.length) : undefined
        if (!path || !isAbsolute(path) || path.trim() !== path || path.includes('\0')) throw new Error(usage)
        roots.add(path)
    }
    return [...roots]
}

// Open the selected roots only. No recursive traversal, file reads, writes,
// directory contents in logs, or persistent "granted" flags.
export function checkWorkspaceRead(roots: string[]) {
    if (!roots.length || roots.some(root => !isAbsolute(root))) throw new Error(usage)
    for (const [i, root] of roots.entries()) {
        try {
            const directory = opendirSync(root, { bufferSize: 1 })
            try {
                directory.readSync()
                accessSync(root, constants.X_OK)
            } finally {
                directory.closeSync()
            }
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code
            const reason = code === 'ENOENT' || code === 'ENOTDIR'
                ? 'Directory missing or not a folder.'
                : 'Check folder permissions and System Settings > Privacy & Security > Files and Folders.'
            throw new Error('Workspace access failed for project #' + (i + 1) + '. ' + reason)
        }
    }
}

export async function verifyMacWorkspaces(binary: string, projects: string[]) {
    const roots = [...new Set(projects)]
    if (!roots.length || roots.some(root => !isAbsolute(root))) throw new Error(usage)
    console.log('Checking selected projects on this Mac. Allow the requested folder access for hapi if prompted.')
    // Run from the final installation path under the CLI's own responsibility,
    // even when a terminal or the previous version launches the check.
    let stdout: string
    try {
        const result = await execute(binary, ['__mac-workspace-check', ...roots], {
            cwd: '/', timeout: 120_000, killSignal: 'SIGKILL', maxBuffer: 4096,
            env: {
                HOME: process.env.HOME, PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
                TMPDIR: process.env.TMPDIR, HAPI_HOME: process.env.HAPI_HOME,
                [DISCLAIM_RESPONSIBILITY_ENV]: String(process.pid)
            }
        })
        stdout = result.stdout.trim()
    } catch (error) {
        const { stderr, killed } = error as { stderr?: string; killed?: boolean }
        const detail = stderr?.split('\n').find(line => line.startsWith('Workspace access failed'))
        throw new Error(detail || (killed
            ? 'Workspace access timed out. Retry while at this Mac.'
            : 'Workspace access could not be verified by the installed client. Retry on this Mac.'))
    }
    if (stdout !== 'hapi-workspaces-ok ' + roots.length) {
        throw new Error('Workspace access was not confirmed by this client version.')
    }
    console.log('Workspace access verified for ' + roots.length + ' project(s).')
}
