import { Hono } from 'hono'
import { z } from 'zod'
import type { AccountStore } from '../../store/accountStore'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

const createSchema = z.object({
    username: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_.@-]+$/u)
        .refine(name => !['admin', 'default', 'owner', '管理员'].includes(name.toLowerCase()))
}).strict()

export function createAdminUserRoutes(accounts: AccountStore, getEngine: () => SyncEngine | null) {
    const app = new Hono<WebAppEnv>()
    app.use('*', async (c, next) => {
        c.header('Cache-Control', 'no-store')
        if (c.get('namespace') !== 'default') return c.json({ error: 'Owner only' }, 403)
        return next()
    })
    app.get('/', (c) => {
        const engine = getEngine()
        const users = accounts.list().map(({ id, username, namespace, status, createdAt, lastActiveAt }) => ({
            id, username, status, createdAt, lastActiveAt,
            onlineDevices: status === 'active' ? engine?.getOnlineMachinesByNamespace(namespace).length ?? 0 : 0
        }))
        return c.json({ users })
    })
    app.post('/', async (c) => {
        const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
        if (!parsed.success) return c.json({ error: 'Invalid username' }, 400)
        const result = accounts.create(parsed.data.username)
        return result ? c.json(result, 201) : c.json({ error: 'Username already exists' }, 409)
    })
    for (const action of ['disable', 'enable', 'reset-key'] as const) {
        app.post(`/:id/${action}`, (c) => {
            const id = Number(c.req.param('id'))
            if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'Invalid id' }, 400)
            const result = accounts.change(id, action)
            return result ? c.json({ ok: true, ...result }) : c.json({ error: 'Member not found' }, 404)
        })
    }
    return app
}
