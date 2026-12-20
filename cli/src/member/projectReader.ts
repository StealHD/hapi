import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { CodexProjectRequestSchema, type CodexDesktopPage, type CodexProjectHistory } from '@hapi/protocol/schemas'
import { indexCodexProjects } from '@hapi/protocol'
import { normalizeWindowsDriveRoot, type ProjectWorkspaceRoot } from '@/api/machinePathPolicy'
import { ApiClient } from '@/api/api'
import { readSettings } from '@/persistence'
import { CodexAppServerClient } from '@/codex/codexAppServerClient'
import { desktopThread, readDesktopProjects, readProjectPage } from '@/codex/shared/desktopCooperation'
import { desktopBinary } from '@/codex/shared/desktopConfig'
import { nonUserDesktopIds } from '@/codex/shared/desktopSources'
import { initializeSharedClient } from '@/codex/shared/launch'
import { record, string } from '@/codex/shared/gateway'
import { windowsSystemTool } from '@/utils/windowsSystemTools'
import { projectHomeKey, selectedProjectHome, usesWindowsProjectWorkspace } from './projectPreferences'
import { resolveSelectedCodexCommand } from '@/codex/utils/codexExecutable'
import { asyncQuestionReplies, asyncQuestionsForItem } from '@/codex/shared/asyncQuestions'
import { supportsWindowsControl, windowsDesktopPilot, type WindowsDesktopSource } from './windowsDesktop'

export function projectBinaryOrder(pilot: boolean, paths: string[], override?: string): string[] {
    return [...new Set([...(override ? [override] : []), ...(pilot ? [...paths, 'codex'] : ['codex', ...paths])])]
}

function executableCandidates(pilot: boolean): string[] {
    const candidates = new Set<string>()
    if (process.env.HAPI_CODEX_APP_SERVER_BIN) candidates.add(process.env.HAPI_CODEX_APP_SERVER_BIN)
    if (process.platform === 'darwin' && existsSync(desktopBinary)) candidates.add(desktopBinary)
    // The answer adapter and project reader must name the same native CLI.
    // Keep explicit overrides first and preserve PATH priority outside the Windows pilot.
    if (process.platform !== 'win32') candidates.add('codex')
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
    if (process.platform !== 'win32') return [...candidates]
    return projectBinaryOrder(pilot, [...candidates], process.env.HAPI_CODEX_APP_SERVER_BIN)
}

type ProjectReader = {
    home: string
    token: string
    pilot: boolean
    client?: Promise<CodexAppServerClient>
    catalog?: Promise<CodexDesktopPage['projects']>
    workspaceRoots: ProjectWorkspaceRoot[]
    desktop?: WindowsDesktopSource
}

let reader: ProjectReader | undefined

function disconnectClient(current: ProjectReader) {
    current.desktop = undefined
    const client = current.client
    current.client = undefined
    if (client) void client.then(connected => connected.disconnect({ gracefulTimeoutMs: 1000 })).catch(() => {})
}

export function closeProjectReader() {
    const previous = reader
    reader = undefined
    if (previous) disconnectClient(previous)
}

function selectReader(token: string) {
    const home = selectedProjectHome(token)
    const pilot = !!home && windowsDesktopPilot(token, home)
    if (reader && (reader.home !== home || reader.token !== token || reader.pilot !== pilot)) closeProjectReader()
    if (!home) return undefined
    return reader ??= { home, token, pilot, workspaceRoots: [] }
}

function isCurrentReader(current: ProjectReader): boolean {
    return reader === current && selectedProjectHome(current.token) === current.home
}

async function connect(current: ProjectReader) {
    const { home } = current
    let fallback: CodexAppServerClient | undefined
    const pilot = current.pilot
    for (const candidate of executableCandidates(pilot)) {
        let command
        try { command = pilot ? resolveSelectedCodexCommand(candidate) : undefined }
        catch { continue }
        const binary = command && !command.args.length ? command.command : candidate
        const client = new CodexAppServerClient({ binary, codexHome: home })
        try {
            await initializeSharedClient(client)
            const probe = record(await client.request('project/list', { limit: 1, sortKey: 'position' }))
            if (!Array.isArray(probe.data)) throw new Error('Invalid project list')
            if (pilot) {
                if (!/^[a-z]:[\\/].+\.exe$/i.test(binary) || !await supportsWindowsControl(client)) {
                    if (!fallback) fallback = client
                    else await client.disconnect({ gracefulTimeoutMs: 1000 })
                    continue
                }
                current.desktop = { home, binary }
                await fallback?.disconnect({ gracefulTimeoutMs: 1000 }).catch(() => {})
            }
            return client
        } catch {
            await client.disconnect({ gracefulTimeoutMs: 1000 })
        }
    }
    if (fallback) return fallback
    throw new Error('Codex project/list is unavailable. Check the selected Codex home and update the local Codex application.')
}

export function projectMessages(turns: unknown[], threadId?: string, preceding: unknown[] = []): CodexProjectHistory['messages'] {
    const messages: CodexProjectHistory['messages'] = []
    const questions = new Map<string, string>()
    for (const [position, turn] of [...preceding, ...turns].entries()) {
        const items = record(turn).items
        if (!Array.isArray(items)) continue
        for (const value of items) {
            const item = record(value)
            if (threadId) for (const q of asyncQuestionsForItem(threadId, item)) questions.set(q.questionItemId, q.title)
            if (position < preceding.length) continue
            if (item.type === 'agentMessage' && typeof item.text === 'string') messages.push({ role: 'assistant', text: item.text })
            if (item.type === 'userMessage' && Array.isArray(item.content)) {
                const text = item.content.map(record).map(part => typeof part.text === 'string' ? part.text
                    : ['image', 'localImage'].includes(String(part.type)) ? '[image]' : '').filter(Boolean).join('\n')
                if (!text) continue
                const replies = threadId && item.content.length === 1 ? asyncQuestionReplies(text, true) : []
                if (replies.length && replies.every(r => r.answer.trim() && r.question && questions.get(r.questionItemId) === r.question)) {
                    messages.push({ role: 'user', text: replies.map(r => r.question + '\n' + r.answer).join('\n\n') })
                    for (const reply of replies) questions.delete(reply.questionItemId)
                } else messages.push({ role: 'user', text })
            }
        }
    }
    return messages
}

const includeOfficialProject = async () => true
async function resolveProjectWorkspaceRoots(projects: CodexDesktopPage['projects']): Promise<ProjectWorkspaceRoot[]> {
    const directories = new Set(projects.flatMap(project => project.roots))
    const roots = await Promise.all([...directories].map(async directory => {
        // On Windows, "\folder" is relative to the current drive.
        if (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(directory)) return null
        try {
            const realPath = normalizeWindowsDriveRoot(await realpath(directory))
            return (await stat(realPath)).isDirectory() ? { directory, realPath } : null
        } catch {
            return null
        }
    }))
    return roots.filter(root => root !== null)
}

function readCatalog(current: ProjectReader): Promise<CodexDesktopPage['projects']> {
    if (current.catalog) return current.catalog
    const client = current.client ??= connect(current)
    // The heartbeat and the Hub index share the same in-flight catalog read.
    current.catalog = (async () => {
        const projects = await readDesktopProjects(await client, includeOfficialProject)
        const roots = usesWindowsProjectWorkspace() ? await resolveProjectWorkspaceRoots(projects) : []
        if (!isCurrentReader(current) || current.client !== client) throw new Error('Project source changed')
        current.workspaceRoots = roots
        return projects
    })().catch(error => {
        current.workspaceRoots = []
        if (current.client === client) disconnectClient(current)
        throw error
    }).finally(() => { current.catalog = undefined })
    return current.catalog
}

export function projectWorkspaceRoots(token: string): readonly ProjectWorkspaceRoot[] {
    return selectReader(token)?.workspaceRoots ?? []
}

export function windowsDesktopSource(token: string): WindowsDesktopSource | undefined {
    const current = selectReader(token)
    return current?.pilot && current.workspaceRoots.length ? current.desktop : undefined
}

export async function refreshProjectWorkspaceRoots(token: string): Promise<void> {
    const current = selectReader(token)
    if (current) await readCatalog(current)
}

export async function projectRequest(raw: unknown, token: string) {
    const request = CodexProjectRequestSchema.parse(raw)
    const current = selectReader(token)
    if (!current) throw new Error('Project sync needs confirmation on this device.')
    const { home } = current
    try {
        if (request.action === 'index') {
            const connection = current.client ??= connect(current)
            const projects = await readCatalog(current)
            const page = await readProjectPage(await connection, home, request.cursor, includeOfficialProject, projects)
            if (!isCurrentReader(current)) throw new Error('Project source changed')
            return page
        }
        if (request.home !== projectHomeKey(home)) throw new Error('Project source changed')
        const session = await (await ApiClient.create()).getSession(request.sessionId)
        const meta = session.metadata
        if (!meta?.codexDesktop?.projectIndex || meta.codexDesktop.home !== request.home || meta.codexSessionId !== request.threadId
            || meta.machineId !== (await readSettings()).machineId || meta.codexDesktop.missing
            || meta.conversationHistoryDiverged || meta.lifecycleState === 'archived') throw new Error('Project conversation unavailable')
        const client = await (current.client ??= connect(current))
        const params = { threadId: request.threadId }
        const header = record(record(await client.request('thread/read', { ...params, includeTurns: false })).thread)
        const thread = desktopThread(header)
        const projects = await readCatalog(current)
        if (!thread || thread.id !== request.threadId || !indexCodexProjects(projects)(thread.cwd, thread.projectId)
            || (header.threadSource == null && (await nonUserDesktopIds(home, [thread.id])).has(thread.id))) throw new Error('Conversation is outside the official projects')
        let turns: unknown[]
        let preceding: unknown[] = []
        let nextCursor: string | null
        if (header.historyMode === 'paginated') {
            const page = record(await client.request('thread/turns/list', { ...params, cursor: request.cursor, sortDirection: 'desc', itemsView: 'full', limit: 12 }))
            if (!Array.isArray(page.data)) throw new Error('Invalid Codex history')
            turns = [...page.data].reverse()
            nextCursor = string(page.nextCursor) ?? null
            // A reply can start the page immediately after its question. Bound
            // the lookback and never project older messages into this page.
            const first = record(turns[0]).items
            if (usesWindowsProjectWorkspace() && nextCursor && Array.isArray(first) && first.some(value => {
                const parts = record(value).content
                return Array.isArray(parts) && asyncQuestionReplies(string(record(parts[0]).text) ?? '', true).length
            })) {
                const older = record(await client.request('thread/turns/list', { ...params, cursor: nextCursor, sortDirection: 'desc', itemsView: 'full', limit: 1 }).catch(() => null))
                if (Array.isArray(older.data)) preceding = older.data
            }
        } else {
            const all = record(record(await client.request('thread/read', { ...params, includeTurns: true })).thread).turns
            if (!Array.isArray(all)) throw new Error('Invalid Codex history')
            const end = request.cursor === undefined ? all.length : Number(request.cursor)
            if (!Number.isSafeInteger(end) || end < 0 || end > all.length) throw new Error('Invalid history cursor')
            const start = Math.max(0, end - 12)
            turns = all.slice(start, end)
            if (start) preceding = all.slice(start - 1, start)
            nextCursor = start ? String(start) : null
        }
        if (!isCurrentReader(current)) throw new Error('Project source changed')
        return { messages: projectMessages(turns, usesWindowsProjectWorkspace() ? thread.id : undefined, preceding), nextCursor } satisfies CodexProjectHistory
    } catch (error) {
        if (reader === current && !current.catalog) disconnectClient(current)
        throw error
    }
}
