import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fake = vi.hoisted(() => ({ native: vi.fn(), session: vi.fn(), home: vi.fn(), managedWorkspace: vi.fn() }))
vi.mock('@/codex/codexAppServerClient', () => ({
    CodexAppServerClient: class {
        request = fake.native
        async connect() {}
        async initialize() {}
        async disconnect() {}
    }
}))
vi.mock('@/api/api', () => ({ ApiClient: { create: async () => ({ getSession: fake.session }) } }))
vi.mock('@/persistence', async importOriginal => ({
    ...await importOriginal<typeof import('@/persistence')>(), readSettings: async () => ({ machineId: 'pc' })
}))
vi.mock('./projectPreferences', async importOriginal => ({
    ...await importOriginal<typeof import('./projectPreferences')>(), selectedProjectHome: fake.home, usesWindowsProjectWorkspace: fake.managedWorkspace
}))

import { closeProjectReader, projectRequest, projectWorkspaceRoots, refreshProjectWorkspaceRoots, windowsDesktopSource } from './projectReader'
import * as windows from './windowsDesktop'
import * as executable from '@/codex/utils/codexExecutable'
import { projectHomeKey } from './projectPreferences'

const dir = join(tmpdir(), 'hapi-synthetic-codex')
const project = join(tmpdir(), 'official-project')
const home = projectHomeKey(dir)
const threadId = '98077f38-849f-48b9-bbd3-cfef29ba1c5e'
const sessionId = '341d212f-695a-4fb1-90a8-b733a376aff7'
const header = { id: threadId, cwd: project, source: 'cli', threadSource: 'user', createdAt: 1, updatedAt: 2,
    projectId: 'official', historyMode: 'paginated', name: 'Native topic' }
const request = { action: 'history', sessionId, threadId, home }
beforeEach(() => {
    closeProjectReader()
    vi.clearAllMocks()
    fake.home.mockReturnValue(dir)
    fake.managedWorkspace.mockReturnValue(false)
    fake.session.mockResolvedValue({ metadata: { machineId: 'pc', codexSessionId: threadId, codexDesktop: { projectIndex: true, home } } })
    fake.native.mockImplementation(async (method: string, args: { cursor?: string }) => {
        if (method === 'project/list') return { data: [{ id: 'official', name: 'Official', roots: [{ path: project }] }] }
        if (method === 'thread/list') return { data: [header] }
        if (method === 'thread/read') return { thread: header }
        if (method === 'thread/turns/list') return { data: [{ items: [
            { type: 'userMessage', content: [{ type: 'text', text: args.cursor ? 'older' : 'question' }] },
            { type: 'commandExecution', text: 'private tool output' }, { type: 'agentMessage', text: 'reply' }
        ] }], nextCursor: args.cursor ? null : 'next' }
        throw new Error('Unexpected native method: ' + method)
    })
})
it('fetches only summaries on index and reads a conversation page only when selected', async () => {
    const index = await projectRequest({ action: 'index' }, 'fixture')
    expect(index).toMatchObject({ home, threads: [{ id: threadId, title: 'Native topic' }] })
    expect(fake.native.mock.calls.map(call => call[0])).not.toContain('thread/read')
    expect(fake.native.mock.calls.map(call => call[0])).not.toContain('thread/turns/list')
    const page = await projectRequest(request, 'fixture')
    expect(page).toEqual({ messages: [{ role: 'user', text: 'question' }, { role: 'assistant', text: 'reply' }], nextCursor: 'next' })
    expect(await projectRequest({ ...request, cursor: 'next' }, 'fixture')).toMatchObject({ messages: [{ text: 'older' }, { text: 'reply' }], nextCursor: null })
})
it('checks the selected source and original machine before asking Codex for a conversation', async () => {
    fake.home.mockReturnValue(null)
    await expect(projectRequest(request, 'fixture')).rejects.toThrow('confirmation')
    fake.home.mockReturnValue(dir)
    await expect(projectRequest({ ...request, home: 'b'.repeat(64) }, 'fixture')).rejects.toThrow('source changed')
    fake.session.mockResolvedValue({ metadata: { machineId: 'different', codexSessionId: threadId, codexDesktop: { projectIndex: true, home } } })
    await expect(projectRequest(request, 'fixture')).rejects.toThrow('unavailable')
    expect(fake.native.mock.calls.map(call => call[0])).not.toContain('thread/read')
})

afterEach(closeProjectReader)

it('pins the verified Windows executable and revokes it on a source switch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'hapi-win-source-'))
    const pilot = vi.spyOn(windows, 'windowsDesktopPilot').mockReturnValue(true)
    const selected = vi.spyOn(executable, 'resolveSelectedCodexCommand').mockReturnValue({ command: 'C:\\Apps\\codex.exe', args: [] })
    const check = vi.spyOn(windows, 'supportsWindowsControl').mockResolvedValue(true)
    fake.managedWorkspace.mockReturnValue(true)
    fake.native.mockImplementation(async (method: string) => {
        if (method === 'project/list') return { data: [{ id: 'official', name: 'Test', roots: [{ path: root }] }] }
        throw new Error('unexpected method ' + method)
    })
    try {
        expect(windowsDesktopSource('account')).toBeUndefined()
        await refreshProjectWorkspaceRoots('account')
        expect(windowsDesktopSource('account')).toEqual({ home: dir, binary: 'C:\\Apps\\codex.exe' })
        expect(check).toHaveBeenCalledTimes(1)
        pilot.mockReturnValue(false)
        expect(windowsDesktopSource('account')).toBeUndefined()
        pilot.mockReturnValue(true)
        expect(windowsDesktopSource('account')).toBeUndefined()
        await refreshProjectWorkspaceRoots('account')
        expect(windowsDesktopSource('account')?.home).toBe(dir)
        expect(check).toHaveBeenCalledTimes(2)
        fake.home.mockReturnValue(join(dir, 'new'))
        expect(windowsDesktopSource('account')).toBeUndefined()
        check.mockResolvedValue(false)
        await refreshProjectWorkspaceRoots('account')
        expect(windowsDesktopSource('account')).toBeUndefined()
        expect(projectWorkspaceRoots('account')).toHaveLength(1)
    } finally {
        check.mockRestore()
        selected.mockRestore()
        pilot.mockRestore()
        await rm(root, { recursive: true, force: true })
    }
})

it('shares a complete catalog and updates all existing formal roots as projects change', async () => {
    const base = await mkdtemp(join(tmpdir(), 'hapi-project-roots-'))
    const first = join(base, '项目一')
    const second = join(base, 'second')
    const third = join(base, 'third')
    const file = join(base, 'file')
    await Promise.all([mkdir(first), mkdir(second), mkdir(third), writeFile(file, '')])
    fake.managedWorkspace.mockReturnValue(true)
    let projects = [{ id: 'official', name: 'Official', roots: [first, second, file, join(base, 'missing')].map(path => ({ path })) }]
    fake.native.mockImplementation(async (method: string) => {
        if (method === 'thread/list') return { data: [header] }
        if (method === 'project/list') return { data: projects }
        throw new Error('Unexpected native method: ' + method)
    })

    try {
        await Promise.all([refreshProjectWorkspaceRoots('fixture'), projectRequest({ action: 'index' }, 'fixture')])
        expect(fake.native.mock.calls.filter(([method, params]) => method === 'project/list' && params.limit === 100)).toHaveLength(1)
        expect(projectWorkspaceRoots('fixture')).toEqual([
            { directory: first, realPath: await realpath(first) },
            { directory: second, realPath: await realpath(second) },
        ])

        projects = [{ id: 'updated', name: 'Updated', roots: [{ path: third }] }]
        await refreshProjectWorkspaceRoots('fixture')
        expect(projectWorkspaceRoots('fixture').map(root => root.directory)).toEqual([third])

        const readPage = fake.native.getMockImplementation()!
        fake.native.mockImplementation(async (method: string, params: { cursor?: string }) => {
            if (params.cursor) throw new Error('catalog unavailable')
            return { ...await readPage(method, params), nextCursor: 'next-page' }
        })
        await expect(refreshProjectWorkspaceRoots('fixture')).rejects.toThrow('catalog unavailable')
        expect(projectWorkspaceRoots('fixture')).toEqual([])

        fake.native.mockImplementation(readPage)
        await refreshProjectWorkspaceRoots('fixture')
        expect(projectWorkspaceRoots('fixture').map(root => root.directory)).toEqual([third])
        projects = []
        await refreshProjectWorkspaceRoots('fixture')
        expect(projectWorkspaceRoots('fixture')).toEqual([])
    } finally {
        await rm(base, { recursive: true, force: true })
    }
})

it('revokes the old source immediately and discards an in-flight catalog after consent changes', async () => {
    const base = await mkdtemp(join(tmpdir(), 'hapi-project-source-'))
    const official = { id: 'same', name: 'Project', roots: [{ path: base }] }
    const page = { data: [official] }
    fake.managedWorkspace.mockReturnValue(true)
    fake.native.mockResolvedValue(page)
    try {
        await refreshProjectWorkspaceRoots('fixture')
        expect(projectWorkspaceRoots('fixture')).toHaveLength(1)

        let completeCatalog!: (value: typeof page) => void
        fake.native.mockImplementationOnce(() => new Promise(resolve => { completeCatalog = resolve }))
        const pending = refreshProjectWorkspaceRoots('fixture')
        const rejected = expect(pending).rejects.toThrow('source changed')
        await vi.waitFor(() => expect(completeCatalog).toBeTypeOf('function'))
        fake.home.mockReturnValue(null)
        expect(projectWorkspaceRoots('fixture')).toEqual([])
        fake.home.mockReturnValue(dir)
        expect(projectWorkspaceRoots('fixture')).toEqual([])
        completeCatalog(page)
        await rejected
        expect(projectWorkspaceRoots('fixture')).toEqual([])
    } finally {
        await rm(base, { recursive: true, force: true })
    }
})
