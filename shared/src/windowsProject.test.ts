import { expect, it } from 'bun:test'
import { canOpenWindowsProject } from './codexProjects'
import { MACHINE_CAPABILITIES } from './runnerCapabilities'
import type { MachineMetadata, Metadata } from './schemas'

const home = 'b'.repeat(64)
const path = 'D:\\Projects\\示例'
const desktop = { projectIndex: true, home, projectId: 'p', createdAt: 1, updatedAt: 2 } as const
const row: Metadata = { path, host: 'test', flavor: 'codex', machineId: 'pc', codexSessionId: 'native', codexDesktop: desktop }
const metadata: MachineMetadata = {
    host: 'test', platform: 'win32', happyCliVersion: 'test', projectIndexHome: home, workspaceRootsRestricted: true,
    capabilities: [MACHINE_CAPABILITIES.CodexProjectIndex, MACHINE_CAPABILITIES.WindowsCodexDesktop],
    workspaceRoots: [path], codexProjects: { home, projects: [{ id: 'p', name: 'test', roots: [path] }] },
    projectIndexStatus: { home, state: 'ready' },
}
const machine = { active: true, id: 'pc', metadata }

it('checks the current machine, index home, capability and authorized project for each open', () => {
    expect(canOpenWindowsProject(machine, row)).toBe(true)
    expect(canOpenWindowsProject({ ...machine, active: false }, row)).toBe(false)
    expect(canOpenWindowsProject({ ...machine, id: 'different' }, row)).toBe(false)
    const changes: Partial<MachineMetadata>[] = [
        { platform: 'darwin' }, { platform: 'linux' }, { projectIndexHome: null }, { workspaceRoots: [] },
        { workspaceRootsRestricted: undefined }, { projectIndexStatus: { home, state: 'unavailable' } },
        { projectIndexHome: 'c'.repeat(64) }, { capabilities: ['codexDesktop', 'codexProjectIndex'] },
        { codexProjects: { home, projects: [] } }, { codexProjects: { home, projects: [{ id: 'p', name: 'moved', roots: ['D:\\new'] }] } },
    ]
    for (const change of changes) expect(canOpenWindowsProject({ ...machine, metadata: { ...metadata, ...change } }, row)).toBe(false)
})

it('never treats a regular, archived, missing, blocked or mismatched row as a controllable Windows history', () => {
    const changes: Partial<Metadata>[] = [{ codexDesktop: undefined }, { codexSessionId: undefined },
        { lifecycleState: 'archived' }, { codexDesktopHistoryBlocked: true }, { path: path + 'other' },
        { codexDesktop: { ...desktop, missing: true } }, { codexDesktop: { ...desktop, projectId: 'removed' } }]
    for (const change of changes) expect(canOpenWindowsProject(machine, { ...row, ...change })).toBe(false)
})
