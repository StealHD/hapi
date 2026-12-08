import { beforeEach, expect, it, vi } from 'vitest'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fake = vi.hoisted(() => ({ native: vi.fn(), session: vi.fn(), home: vi.fn() }))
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
    ...await importOriginal<typeof import('./projectPreferences')>(), selectedProjectHome: fake.home
}))

import { closeProjectReader, projectRequest } from './projectReader'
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
