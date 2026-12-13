import type { MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { jwtVerify } from 'jose'
import { requestNamespace } from '../../utils/requestNamespace'
import type { MfaStore } from '../../store/mfaStore'
import type { AccountStore } from '../../store/accountStore'

export type WebAppEnv = {
    Variables: {
        deviceId?: string
        userId: number
        namespace: string
    }
}

const jwtPayloadSchema = z.object({
    uid: z.number(),
    ns: z.string().min(1),
    gen: z.number().int().positive().optional(),
    did: z.string().min(1).optional(),
    runner: z.boolean().optional(),
    av: z.number().int().positive().optional()
})

export async function verifyWebJwt(token: string, jwtSecret: Uint8Array, accounts?: Pick<AccountStore, 'isCurrent'>, mfa?: MfaStore) {
    const verified = await jwtVerify(token, jwtSecret, { algorithms: ['HS256'] })
    const claims = jwtPayloadSchema.parse(verified.payload)
    if (claims.ns !== 'default' &&
        (!claims.av || !accounts?.isCurrent(claims.ns, claims.uid, claims.av))) {
        throw new Error('Revoked account')
    }
    if (claims.did ? !mfa?.validDevice(claims.ns, claims.did, claims.runner ? 'runner' : 'web')
        : claims.runner || mfa?.required(claims.ns) || (mfa && mfa.generation(claims.ns) !== (claims.gen ?? 0))) throw new Error('Device authentication required')
    return claims
}

// A Runner may use peer/session helpers but cannot administer the Hub or open a terminal.
function runnerRoute(method: string, path: string): boolean {
    if (method === 'GET') return /^\/api\/(machines|hub-settings|activity|sessions(\/[^/]+(\/(messages|jobs))?)?)$/.test(path)
    if (method === 'POST') return /^\/api\/(machines\/[^/]+\/spawn|sessions\/[^/]+\/(resume|messages(\/([^/]+\/steer|queued-state))?|permission-mode|receipts))$/.test(path)
    return ['PUT', 'PATCH', 'DELETE'].includes(method) && /^\/api\/sessions\/[^/]+\/jobs\/[^/]+$/.test(path)
}

export function createAuthMiddleware(jwtSecret: Uint8Array, accounts?: Pick<AccountStore, 'isCurrent'>, mfa?: MfaStore): MiddlewareHandler<WebAppEnv> {
    return async (c, next) => {
        const path = c.req.path
        if (
            path === '/api/auth'
            || path === '/api/bind'
            || path === '/api/passkey/login/verify'
        ) {
            await next()
            return
        }

        const authorization = c.req.header('authorization')
        const tokenFromHeader = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : undefined
        const tokenFromQuery = path === '/api/events' ? c.req.query().token : undefined
        const token = tokenFromHeader ?? tokenFromQuery

        if (!token) {
            return c.json({ error: 'Missing authorization token' }, 401)
        }

        let claims
        try {
            claims = await verifyWebJwt(token, jwtSecret, accounts, mfa)
        } catch {
            return c.json({ error: 'Invalid token' }, 401)
        }
        if (claims.runner && !runnerRoute(c.req.method, path)) return c.json({ error: 'Runner scope' }, 403)
        if (claims.did) c.set('deviceId', claims.did)
        c.set('userId', claims.uid)
        c.set('namespace', claims.ns)
        return await requestNamespace.run(claims.ns, next)
    }
}
