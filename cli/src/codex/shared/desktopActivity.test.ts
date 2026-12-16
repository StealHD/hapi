import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DesktopActivity } from './desktopActivity'

const home = 'a'.repeat(64)
const page = (...ids: string[]) => ({ home, projects: [], threads: ids.map(id =>
    ({ id, cwd: '/work', createdAt: 1, updatedAt: Date.now() })) })

afterEach(() => { vi.useRealTimers() })

describe('desktop work snapshots', () => {
    it('uses only the latest indexed turn, with no transcript tables or database creation', () => {
        const child = spawnSync('bun', ['-e', `
            import { Database } from 'bun:sqlite'
            import { mkdtempSync, rmSync, existsSync } from 'node:fs'
            import { join } from 'node:path'
            import { tmpdir } from 'node:os'
            import { runningDesktopTurns } from './src/codex/shared/desktopActivity'
            const dir = mkdtempSync(join(tmpdir(), 'desktop-activity-'))
            const file = join(dir, 'thread_history_1.sqlite')
            try {
                await runningDesktopTurns(dir, ['none']).catch(() => {})
                if (existsSync(file)) throw Error('Created missing history')
                const db = new Database(file)
                db.exec("CREATE TABLE thread_turns(thread_id TEXT, rollout_ordinal INTEGER, status TEXT, completed_at INTEGER);" +
                    "CREATE UNIQUE INDEX idx_thread_turns_page ON thread_turns(thread_id, rollout_ordinal);" +
                    "INSERT INTO thread_turns VALUES ('a',1,'inProgress',NULL),('a',2,'completed',10)," +
                    "('b',1,'inProgress',NULL),('c',2,'interrupted',NULL),('d',1,'failed',NULL)," +
                    "('e',1,'inProgress',10),('private',1,'inProgress',NULL)")
                console.log(JSON.stringify(await runningDesktopTurns(dir, ['a','b','c','d','e','missing'])))
                db.close()
            } finally { rmSync(dir, { recursive: true, force: true }) }
        `], { encoding: 'utf8', timeout: 10_000 })
        expect(child.status, child.stderr).toBe(0)
        expect(JSON.parse(child.stdout)).toEqual(['b'])
    })

    it('coalesces changes and gets a completion even without another catalog update', async () => {
        vi.useFakeTimers()
        const send = vi.fn()
        const read = vi.fn().mockResolvedValueOnce(['b', 'a']).mockResolvedValueOnce(['a', 'b']).mockResolvedValue([])
        const monitor = new DesktopActivity('/codex', send, read)
        monitor.observe(page('a', 'b'))
        await vi.advanceTimersByTimeAsync(4000)
        expect(send).toHaveBeenCalledTimes(1)
        expect(monitor.heartbeat()).toEqual({ home, running: ['a', 'b'] })
        await vi.advanceTimersByTimeAsync(2000)
        expect(send).toHaveBeenLastCalledWith({ home, running: [] })
        expect(monitor.heartbeat()).toBeUndefined()
        monitor.stop()
        await vi.advanceTimersByTimeAsync(6000)
        expect(read).toHaveBeenCalledTimes(3)
    })

    it('ignores stale hints, limits probes and stops renewing on read failure or lost index', async () => {
        vi.useFakeTimers()
        const send = vi.fn()
        const read = vi.fn().mockResolvedValueOnce(['active']).mockRejectedValue(new Error('busy'))
        const monitor = new DesktopActivity('/codex', send, read)
        monitor.observe({ ...page(), threads: [{ id: 'old', createdAt: 1, updatedAt: 1, cwd: '/work' }] })
        await vi.advanceTimersByTimeAsync(2000)
        expect(read).not.toHaveBeenCalled()
        monitor.observe(page('active', ...Array.from({ length: 200 }, (_, i) => String(i))))
        await vi.advanceTimersByTimeAsync(6000)
        expect(read.mock.calls[0]![1]).toHaveLength(128)
        expect(monitor.heartbeat()?.running).toEqual(['active'])
        await vi.advanceTimersByTimeAsync(30000)
        expect(monitor.heartbeat()).toBeUndefined()
        expect(send).toHaveBeenCalledTimes(1)
        expect(vi.getTimerCount()).toBe(0)
    })
})
