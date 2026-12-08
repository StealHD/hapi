import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

// Some bundled servers return threadSource: null even for automation runs.
// Only supplement IDs the server already listed. Never discover threads from
// SQLite or read messages, and keep old profiles without source labels usable.
export async function nonUserDesktopIds(home: string, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set()
    const state = (await readdir(home, { withFileTypes: true }))
        .filter(entry => entry.isFile() && /^state_\d+\.sqlite$/.test(entry.name))
        .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))[0]
    if (!state) return new Set()

    const { Database } = await import('bun:sqlite')
    const db = new Database(join(home, state.name), { readonly: true })
    try {
        const columns = db.query<{ name: string }, []>('PRAGMA table_info(threads)').all()
        if (!columns.some(column => column.name === 'thread_source')) return new Set()
        const placeholders = ids.map(() => '?').join(',')
        const rows = db.query<{ id: string }, string[]>(
            `SELECT id FROM threads WHERE id IN (${placeholders}) AND thread_source IS NOT NULL AND thread_source <> 'user'`
        ).all(...ids)
        return new Set(rows.map(row => row.id))
    } finally { db.close() }
}
