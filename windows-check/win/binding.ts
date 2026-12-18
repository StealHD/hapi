import { selectScope, localPath, type Resolve } from '../build-src/cli/src/member/acceptanceScope'
import { projectPathKey } from '../build-src/shared/src/codexProjects'

type Reader = { request: (method: string, params: any) => Promise<any> }
type Selected = { threadId: string, projectId: string, byRoot: boolean, work: string, root: string, pin: string }
type Catalog = { id: string, roots: string[] }[]
const same = (a: string, b: string) => projectPathKey(a) === projectPathKey(b)
const standalone = (t: any) => !t.archived && !t.archivedAt && !t.ephemeral && !t.parentThreadId &&
    !t.attachedToThreadId && (t.threadSource == null || t.threadSource === 'user') &&
    ['appServer', 'vscode', 'cli'].includes(t.source)

export async function locateThread(owner: Reader, initial: string, since: number,
    report: (reason: string) => void, resolve?: Resolve): Promise<Selected | undefined> {
    const seed = initial.split(' ')[0]!
    let fields = ''
    const wait = (reason: string) => { report(reason + fields); return undefined }
    // Only allow static diagnostic labels. Never emit native text, IDs, paths or RPC errors.
    let phase = 'list'
    try {
        const page = await owner.request('thread/list', { limit: 100, sortKey: 'updated_at',
            sortDirection: 'desc', archived: false, useStateDbOnly: true, modelProviders: [] })
        if (!Array.isArray(page?.data)) return wait('invalid_list')
        const marked = page.data.filter((t: any) => typeof t?.preview === 'string' && t.preview.trim().startsWith(seed))
        const fresh = marked.filter((t: any) => Number.isFinite(t.createdAt) && t.createdAt * 1000 >= since - 5000)
        const candidates = fresh.filter(standalone)
        fields = ' scanned=' + page.data.length + ' marker=' + marked.length + ' fresh=' + fresh.length + ' eligible=' + candidates.length
        if (!marked.length) return wait('waiting_for_preview')
        if (!fresh.length) return wait('old_thread')
        if (!candidates.length) return wait('non_user_or_child')
        if (fresh.length !== 1 || candidates.length !== 1) return wait('ambiguous_threads')
        const listed = candidates[0]
        const id = listed.id
        if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return wait('invalid_thread')
        phase = 'header'
        const { thread: t } = await owner.request('thread/read', { threadId: id, includeTurns: false })
        if (!t || t.id !== id || !standalone(t) || (t.threadSource ?? listed.threadSource) !== 'user' ||
            !Number.isFinite(t.createdAt) || t.createdAt * 1000 < since - 5000) return wait('header_mismatch')
        if (!localPath(t.cwd) || !localPath(listed.cwd) || !same(t.cwd, listed.cwd)) return wait('invalid_directory')
        const byRoot = t.projectId == null || t.projectId === ''
        fields += ' nativeId=' + (byRoot ? 'absent' : 'present')
        if ((!byRoot && (typeof t.projectId !== 'string' || !t.projectId.trim())) ||
            (listed.projectId ?? '') !== (t.projectId ?? '')) return wait('project_changed')
        phase = 'turns'
        const turns = await owner.request('thread/turns/list', { threadId: id, sortDirection: 'asc', limit: 2, itemsView: 'full' })
        const first = turns.data?.[0]
        if (!first || first.status === 'inProgress') return wait('waiting_for_turn')
        if (turns.data.length !== 1 || turns.nextCursor) return wait('extra_turns')
        if (first.status !== 'completed') return wait('turn_not_completed')
        const users = first.items?.filter((i: any) => i.type === 'userMessage') ?? []
        const content = users[0]?.content
        if (users.length !== 1 || content?.length !== 1 || content[0]?.type !== 'text' ||
            content[0]?.text?.trim() !== initial) return wait('first_input_mismatch')
        fields += ' firstInput=exact'
        phase = 'catalog'
        const projects: Catalog = []
        const cursors = new Set<string>(), ids = new Set<string>()
        let cursor: string | undefined
        do {
            const p = await owner.request('project/list', { cursor, limit: 100, sortKey: 'position' })
            if (!Array.isArray(p?.data)) return wait('invalid_catalog')
            for (const project of p.data) {
                if (typeof project.id !== 'string' || !project.id || ids.has(project.id) ||
                    !Array.isArray(project.roots)) return wait('invalid_project')
                ids.add(project.id)
                projects.push({ id: project.id, roots: project.roots.map((r: any) => r.path) })
            }
            cursor = p.nextCursor
            if (cursor && (typeof cursor !== 'string' || cursors.has(cursor) || cursors.size >= 100)) return wait('invalid_cursor')
            if (cursor) cursors.add(cursor)
        } while (cursor)
        phase = 'directory'
        const selected = selectScope(projects,t.cwd,byRoot ? undefined : t.projectId,resolve)
        fields += selected.counts
        if (!selected.ok) return wait(selected.reason)
        const {root,projectId,pin} = selected
        report((byRoot ? 'matched_exact_root' : 'matched_project_id') + fields +
            ' realPath=verified catalog=' + (selected.isolated ? 'isolated' : 'single'))
        return { threadId: id, work: t.cwd, byRoot, root, projectId, pin }
    } catch {
        return wait('unavailable_' + phase)
    }
}

// Stop only after repeated deterministic failures. A normal delayed model answer
// or a temporarily unavailable native index can continue to arrive.
export function conflictGuard() {
    let prior = '', count = 0
    return (line: string) => {
        const reason = line.split(' ')[0]!
        if (!['ambiguous_root','invalid_directory','directory_redirect','ambiguous_threads',
            'first_input_mismatch','extra_turns','non_user_or_child','no_exact_root','id_or_root_mismatch'].includes(reason)) {
            prior = ''
            count = 0
            return false
        }
        count = prior === reason ? count + 1 : 1
        prior = reason
        return count >= (reason === 'no_exact_root' || reason === 'id_or_root_mismatch' ? 6 : 3)
    }
}
