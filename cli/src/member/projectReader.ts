import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { CodexProjectRequestSchema, type CodexProjectHistory } from '@hapi/protocol/schemas'
import { indexCodexProjects } from '@hapi/protocol'
import { ApiClient } from '@/api/api'
import { readSettings } from '@/persistence'
import { CodexAppServerClient } from '@/codex/codexAppServerClient'
import { desktopThread, readDesktopProjects, readProjectPage } from '@/codex/shared/desktopCooperation'
import { desktopBinary } from '@/codex/shared/desktopConfig'
import { nonUserDesktopIds } from '@/codex/shared/desktopSources'
import { initializeSharedClient } from '@/codex/shared/launch'
import { record, string } from '@/codex/shared/gateway'
import { windowsSystemTool } from '@/utils/windowsSystemTools'
import { projectHomeKey, selectedProjectHome } from './projectPreferences'

function executableCandidates(): string[] {
    const candidates = new Set<string>()
    if (process.env.HAPI_CODEX_APP_SERVER_BIN) candidates.add(process.env.HAPI_CODEX_APP_SERVER_BIN)
    if (process.platform === 'darwin' && existsSync(desktopBinary)) candidates.add(desktopBinary)
    candidates.add('codex')
    if (process.platform === 'win32') {
        // A Store installation can contain the compatible app-server even when PATH points to an older npm CLI.
        try {
            const paths = execFileSync(windowsSystemTool('powershell'),
                ['-NoProfile', '-NonInteractive', '-Command', 'Get-AppxPackage -Name OpenAI.Codex | Select-Object -ExpandProperty InstallLocation'],
                { encoding: 'utf8', timeout: 6000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
            for (const root of paths.trim().split(/\r?\n/).filter(Boolean)) {
                for (const rel of ['app/resources/codex.exe', 'app/resources/codex-cli/bin/codex.exe', 'app/resources/bin/codex.exe', 'resources/codex.exe']) {
                    const file = join(root, rel)
                    if (existsSync(file)) candidates.add(file)
                }
            }
        } catch { /* CLI-only installations are supported. */ }
    }
    return [...candidates]
}

let reader: { home: string; client: Promise<CodexAppServerClient> } | undefined
export function closeProjectReader() {
    const previous = reader
    reader = undefined
    if (previous) void previous.client.then(client => client.disconnect({ gracefulTimeoutMs: 1000 })).catch(() => {})
}

async function connect(home: string) {
    for (const binary of executableCandidates()) {
        const client = new CodexAppServerClient({ binary, codexHome: home })
        try {
            await initializeSharedClient(client)
            const probe = record(await client.request('project/list', { limit: 1, sortKey: 'position' }))
            if (!Array.isArray(probe.data)) throw new Error('Invalid project list')
            return client
        } catch {
            await client.disconnect({ gracefulTimeoutMs: 1000 })
        }
    }
    throw new Error('Codex project/list is unavailable. Check the selected Codex home and update the local Codex application.')
}

export function projectMessages(turns: unknown[]): CodexProjectHistory['messages'] {
    const messages: CodexProjectHistory['messages'] = []
    for (const value of turns) {
        const items = record(value).items
        if (!Array.isArray(items)) continue
        for (const value of items) {
            const item = record(value)
            if (item.type === 'agentMessage' && typeof item.text === 'string') messages.push({ role: 'assistant', text: item.text })
            if (item.type === 'userMessage' && Array.isArray(item.content)) {
                const text = item.content.map(record).map(part => typeof part.text === 'string' ? part.text
                    : ['image', 'localImage'].includes(String(part.type)) ? '[image]' : '').filter(Boolean).join('\n')
                if (text) messages.push({ role: 'user', text })
            }
        }
    }
    return messages
}

const includeOfficialProject = async () => true
export async function projectRequest(raw: unknown, token: string) {
    const request = CodexProjectRequestSchema.parse(raw)
    const home = selectedProjectHome(token)
    if (!home) throw new Error('Project sync needs confirmation on this device.')
    if (!reader || reader.home !== home) {
        closeProjectReader()
        reader = { home, client: connect(home) }
    }
    const current = reader
    try {
        const client = await current.client
        if (request.action === 'index') {
            const page = await readProjectPage(client, home, request.cursor, includeOfficialProject)
            if (selectedProjectHome(token) !== home) throw new Error('Project source changed')
            return page
        }
        if (request.home !== projectHomeKey(home)) throw new Error('Project source changed')
        const session = await (await ApiClient.create()).getSession(request.sessionId)
        const meta = session.metadata
        if (!meta?.codexDesktop?.projectIndex || meta.codexDesktop.home !== request.home || meta.codexSessionId !== request.threadId
            || meta.machineId !== (await readSettings()).machineId || meta.codexDesktop.missing
            || meta.conversationHistoryDiverged || meta.lifecycleState === 'archived') throw new Error('Project conversation unavailable')
        const params = { threadId: request.threadId }
        const header = record(record(await client.request('thread/read', { ...params, includeTurns: false })).thread)
        const thread = desktopThread(header)
        const projects = await readDesktopProjects(client, includeOfficialProject)
        if (!thread || thread.id !== request.threadId || !indexCodexProjects(projects)(thread.cwd, thread.projectId)
            || (header.threadSource == null && (await nonUserDesktopIds(home, [thread.id])).has(thread.id))) throw new Error('Conversation is outside the official projects')
        let turns: unknown[]
        let nextCursor: string | null
        if (header.historyMode === 'paginated') {
            const page = record(await client.request('thread/turns/list', { ...params, cursor: request.cursor, sortDirection: 'desc', itemsView: 'full', limit: 12 }))
            if (!Array.isArray(page.data)) throw new Error('Invalid Codex history')
            turns = [...page.data].reverse()
            nextCursor = string(page.nextCursor) ?? null
        } else {
            const all = record(record(await client.request('thread/read', { ...params, includeTurns: true })).thread).turns
            if (!Array.isArray(all)) throw new Error('Invalid Codex history')
            const end = request.cursor === undefined ? all.length : Number(request.cursor)
            if (!Number.isSafeInteger(end) || end < 0 || end > all.length) throw new Error('Invalid history cursor')
            const start = Math.max(0, end - 12)
            turns = all.slice(start, end)
            nextCursor = start ? String(start) : null
        }
        if (selectedProjectHome(token) !== home) throw new Error('Project source changed')
        return { messages: projectMessages(turns), nextCursor } satisfies CodexProjectHistory
    } catch (error) {
        if (reader === current) closeProjectReader()
        throw error
    }
}
