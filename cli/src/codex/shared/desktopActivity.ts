import { join } from 'node:path'
import type { CodexDesktopActivity, CodexDesktopPage } from '@hapi/protocol/schemas'

const recentMs = 15 * 60_000
const sampleMs = 2_000

// Only probe IDs already admitted by the desktop project and source filters.
// An interrupted writer can leave an old inProgress record indefinitely.
export async function runningDesktopTurns(home: string, ids: string[]): Promise<string[]> {
    const { Database } = await import('bun:sqlite')
    const db = new Database(join(home, 'thread_history_1.sqlite'), { readonly: true })
    try {
        db.exec('PRAGMA busy_timeout = 0')
        // Refuse a scan if the native database changes its layout.
        const latest = db.query<{ running: number }, [string]>(`
            SELECT status = 'inProgress' AND completed_at IS NULL AS running
            FROM thread_turns INDEXED BY idx_thread_turns_page WHERE thread_id = ?
            ORDER BY rollout_ordinal DESC LIMIT 1
        `)
        return db.transaction(() => ids.filter(id => latest.get(id)?.running === 1))()
    } finally { db.close() }
}

export class DesktopActivity {
    private readonly candidates = new Map<string, number>()
    private home?: string
    private indexedAt = 0
    private sampledAt = 0
    private current?: CodexDesktopActivity
    private timer?: ReturnType<typeof setTimeout>
    private stopped = false

    constructor(private readonly directory: string, private readonly send: (snapshot: CodexDesktopActivity) => void,
        private readonly read = runningDesktopTurns) {}

    observe(page: CodexDesktopPage): void {
        if (this.stopped) return
        const now = Date.now()
        if (this.home !== page.home) this.candidates.clear()
        this.home = page.home
        this.indexedAt = now
        for (const { id, updatedAt } of page.threads) {
            if (updatedAt >= now - recentMs) this.candidates.set(id, Math.min(updatedAt, now))
            else this.candidates.delete(id)
        }
        if (!this.timer && (this.candidates.size || this.current)) this.schedule()
    }

    private schedule(): void {
        this.timer = setTimeout(() => void this.sample(), sampleMs)
        this.timer.unref()
    }

    private async sample(): Promise<void> {
        const home = this.home!
        const now = Date.now()
        for (const [id, time] of this.candidates) {
            if (time < now - recentMs || now - this.indexedAt > 30_000) this.candidates.delete(id)
        }
        const ids = [...this.candidates].sort((a, b) => b[1] - a[1]).slice(0, 128).map(([id]) => id)
        try {
            const running = ids.length ? (await this.read(this.directory, ids)).sort() : []
            if (this.stopped || home !== this.home) return
            this.sampledAt = now
            const next = { home, running }
            if (running.length || this.current) {
                if (JSON.stringify(this.current) !== JSON.stringify(next)) this.send(next)
                this.current = running.length ? next : undefined
            }
        } catch {
            // Busy, unavailable or incompatible history is unknown. Stop renewing
            // old evidence; a transient read failure must not signal completion.
            if (now - this.sampledAt > 20_000) this.current = undefined
        } finally {
            this.timer = undefined
            if (!this.stopped && this.candidates.size) this.schedule()
        }
    }

    heartbeat(): CodexDesktopActivity | undefined {
        return Date.now() - this.sampledAt <= 20_000 ? this.current : undefined
    }

    stop(): void {
        this.stopped = true
        clearTimeout(this.timer)
        this.candidates.clear()
        this.current = undefined
    }
}
