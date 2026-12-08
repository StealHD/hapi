import type { MiddlewareHandler } from 'hono'
import { z } from 'zod'
import { jwtVerify } from 'jose'
import { requestNamespace } from '../../utils/requestNamespace'
import type { AccountStore } from '../../store/accountStore'

export type WebAppEnv = {
    Variables: {
        userId: number
        namespace: string
    }
}

const jwtPayloadSchema = z.object({
    uid: z.number(),
    ns: z.string().min(1),
    av: z.number().int().positive().optional()
})

export async function verifyWebJwt(token: string, jwtSecret: Uint8Array, accounts?: Pick<AccountStore, 'isCurrent'>) {
    const verified = await jwtVerify(token, jwtSecret, { algorithms: ['HS256'] })
    const claims = jwtPayloadSchema.parse(verified.payload)
    if (claims.ns !== 'default' &&
        (!claims.av || !accounts?.isCurrent(claims.ns, claims.uid, claims.av))) {
        throw new Error('Revoked account')
    }
    return claims
}

export function createAuthMiddleware(jwtSecret: Uint8Array, accounts?: Pick<AccountStore, 'isCurrent'>): MiddlewareHandler<WebAppEnv> {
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
            claims = await verifyWebJwt(token, jwtSecret, accounts)
        } catch {
            return c.json({ error: 'Invalid token' }, 401)
        }
        c.set('userId', claims.uid)
        c.set('namespace', claims.ns)
        return await requestNamespace.run(claims.ns, next)
    }
}
