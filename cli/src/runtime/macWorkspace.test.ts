import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkWorkspaceRead, macWorkspaceArgs, verifyMacWorkspaces } from './macWorkspace'

const homes: string[] = []
function setup() {
    const home = mkdtempSync(join(tmpdir(), 'hapi workspace '))
    homes.push(home)
    return home
}
afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true })
})

describe('Mac directory preflight', () => {
    it('validates explicit roots without touching them in the installer', () => {
        const path = join(tmpdir(), 'nonexistent space', 'selected')
        expect(macWorkspaceArgs(['--workspace-root', path, '--workspace-root=' + path], 'darwin')).toEqual([path])
        for (const args of [['--foo'], ['--workspace-root'], ['--workspace-root='], ['--workspace-root', '../other']]) {
            expect(() => macWorkspaceArgs(args, 'darwin')).toThrow()
        }
        expect(() => macWorkspaceArgs(['--workspace-root', path], 'linux')).toThrow()
        expect(macWorkspaceArgs([], 'win32')).toEqual([])
    })

    it('checks every root including empty directories without reading files or writing a marker', () => {
        const first = setup()
        const empty = join(first, 'empty project')
        mkdirSync(empty)
        const file = join(first, 'private')
        writeFileSync(file, 'unchanged')
        checkWorkspaceRead([first, empty])
        expect(readdirSync(empty)).toEqual([])
        expect(readFileSync(file, 'utf8')).toBe('unchanged')
        expect(() => checkWorkspaceRead([])).toThrow()
        expect(() => checkWorkspaceRead([first, file])).toThrow('project #2')
        expect(() => checkWorkspaceRead([first, join(first, 'gone')])).toThrow('project #2')
    })

    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('fails on unreadable roots', () => {
        const root = setup()
        chmodSync(root, 0)
        try {
            expect(() => checkWorkspaceRead([root])).toThrow('Files and Folders')
        } finally {
            chmodSync(root, 0o700)
        }
    })

    it.skipIf(process.platform === 'win32')('requires an exact receipt from the selected executable, without passing secrets', async () => {
        const root = setup()
        const tool = join(root, 'client')
        vi.stubEnv('CLI_API_TOKEN', 'never-forward')
        vi.spyOn(console, 'log').mockImplementation(() => {})
        writeFileSync(tool, '#!/bin/sh\n[ "$1" = __mac-workspace-check ] && [ "$#" = 2 ] && [ -z "$CLI_API_TOKEN" ] && [ "$HAPI_DISCLAIM_RESPONSIBILITY" = "$PPID" ] && echo hapi-workspaces-ok 1\n', { mode: 0o700 })
        await verifyMacWorkspaces(tool, [root, root])
        await expect(verifyMacWorkspaces(tool, [])).rejects.toThrow('Choose')
        writeFileSync(tool, '#!/bin/sh\necho hapi-workspaces-ok 2\n')
        await expect(verifyMacWorkspaces(tool, [root])).rejects.toThrow('not confirmed')
        writeFileSync(tool, '#!/bin/sh\necho private-error >&2\nexit 1\n')
        await expect(verifyMacWorkspaces(tool, [root])).rejects.toThrow('could not be verified')
    })
})
