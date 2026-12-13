import { Hono } from 'hono'
import { z } from 'zod'
import { sourceIp, stepUp } from './mfa'
import type { MfaStore } from '../../store/mfaStore'
import type { AccountStore } from '../../store/accountStore'
import type { SyncEngine } from '../../sync/syncEngine'
import type { WebAppEnv } from '../middleware/auth'

const createSchema = z.object({
    username: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N}_.@-]+$/u)
        .refine(name => !['admin', 'default', 'owner', '管理员'].includes(name.toLowerCase()))
}).strict()

export function createAdminUserRoutes(accounts: AccountStore, getEngine: () => SyncEngine | null, mfa: MfaStore) {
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
            canSelfEnroll: mfa.canSelfEnroll(namespace),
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
    app.post('/:id/activation', async c => {
        const parsed = z.object({ code: z.string().optional() }).safeParse(await c.req.json().catch(() => ({})))
        if (!parsed.success) return c.json({ error: 'Invalid body' }, 400)
        if (!mfa.enabled('default') || !c.get('deviceId')) return c.json({ error: 'mfa_enrollment_required' }, 403)
        const user = accounts.list().find(a => a.id === Number(c.req.param('id')) && a.status === 'active')
        if (!user) return c.json({ error: 'User not found' }, 404)
        const denied = stepUp(c, mfa, parsed.data.code)
        if (denied) return denied
        mfa.audit('default', sourceIp(c), 'member_activation', 'ok', c.get('deviceId'))
        return c.json(mfa.activation(user.namespace, sourceIp(c)))
    })
    for (const action of ['disable', 'enable', 'reset-key'] as const) {
        app.post(`/:id/${action}`, (c) => {
            const id = Number(c.req.param('id'))
            if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: 'Invalid id' }, 400)
            if (action === 'reset-key') {
                const denied = stepUp(c, mfa)
                if (denied) return denied
                mfa.audit('default', sourceIp(c), 'reset_key', 'ok', c.get('deviceId'))
            }
            const result = accounts.change(id, action)
            return result ? c.json({ ok: true, ...result }) : c.json({ error: 'Member not found' }, 404)
        })
    }
    return app
}
