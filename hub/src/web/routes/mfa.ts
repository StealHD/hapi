import { Hono, type Context } from 'hono'
import { isIP } from 'node:net'
import { z } from 'zod'
import { getOrCreateOwnerId } from '../../config/ownerId'
import { getConfiguration } from '../../configuration'
import type { Store } from '../../store'
import { browserKey } from '../../store/mfaCrypto'
import { MfaError, type Identity, type MfaStore } from '../../store/mfaStore'
import { resolveAccessToken } from '../../utils/accessToken'
import { signWebJwt } from '../authTokens'
import type { WebAppEnv } from '../middleware/auth'

type C = Context<WebAppEnv>
const opaque = z.string().min(1).max(128)
const key = z.string().trim().min(1).max(4096)
const setupRequest = z.union([
    z.object({ accessToken: key, activationCode: opaque }).strict(),
    z.object({ enrollmentId: opaque }).strict()
])
const otp = z.string().regex(/^\d{6}$/)
const browser = z.object({
    deviceName: z.string().trim().min(1).max(128),
    publicKey: z.string().min(1).max(256).refine(value => Boolean(browserKey(value)))
})
const verification = z.object({ challengeId: opaque, code: otp })
const verificationSchema = z.union([
    verification.extend(browser.shape).strict(),
    verification.extend({ deviceName: browser.shape.deviceName, machineId: z.string().min(1).max(256) }).strict()
])

export function sourceIp(c: C): string {
    const address = (c.env as { remoteIp?: string } | undefined)?.remoteIp || 'local'
    // Only trust the last hop of a local reverse proxy, never arbitrary forwarded headers.
    if (['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(address)) {
        const forwarded = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim()
        if (forwarded && isIP(forwarded)) return forwarded
    }
    return address
}

function failure(c: C, error: unknown) {
    if (error instanceof MfaError) return c.json({ error: error.message }, error.status)
    if (error instanceof z.ZodError) return c.json({ error: 'Invalid body' }, 400)
    throw error
}

export function stepUp(c: C, mfa: MfaStore, code = c.req.header('X-Hapi-TOTP')) {
    try {
        mfa.stepUp(c.get('namespace'), sourceIp(c), code)
        return undefined
    } catch (error) {
        return failure(c, error)
    }
}

async function session(secret: Uint8Array, who: Identity & { deviceId: string; expiresAt: number }) {
    const { deviceId, expiresAt, userId, namespace, authVersion, firstName } = who
    const token = await signWebJwt(secret, userId, namespace, authVersion, { deviceId, expiresAt })
    return { token, user: { id: userId, firstName }, deviceId, expiresAt }
}

async function body(c: C) {
    return c.req.json().catch(() => null)
}

export function createMfaRoutes(secret: Uint8Array, store: Store) {
    const app = new Hono<WebAppEnv>()
    const mfa = store.mfa
    app.onError((error, c) => failure(c, error))
    app.post('/auth/mfa/setup', async c => {
        c.header('Cache-Control', 'no-store')
        const input = setupRequest.parse(await body(c))
        if ('enrollmentId' in input) return c.json(mfa.firstSetup(input.enrollmentId, sourceIp(c)))
        const { accessToken, activationCode } = input
        const user = resolveAccessToken(accessToken, getConfiguration().cliApiToken, store.accounts)
        if (!user) throw new MfaError('invalid_activation')
        return c.json(mfa.setup({
            namespace: user.namespace, userId: user.account?.id ?? await getOrCreateOwnerId(),
            authVersion: user.account?.authVersion, firstName: user.account?.username ?? 'Web User'
        }, activationCode, sourceIp(c)))
    })
    app.post('/auth/mfa/confirm', async c => {
        const { setupId, code } = z.object({ setupId: opaque, code: otp }).parse(await body(c))
        return c.json(mfa.confirm(setupId, code, sourceIp(c)))
    })
    app.post('/auth/mfa/enable', async c => {
        const input = browser.extend({ confirmationId: opaque }).parse(await body(c))
        return c.json(await session(secret, mfa.enable(input.confirmationId, input, sourceIp(c))))
    })
    app.post('/auth/mfa/verify', async c => {
        const input = verificationSchema.parse(await body(c))
        const result = mfa.verify(input.challengeId, input.code, input, sourceIp(c))
        if ('runnerToken' in result) return c.json(result)
        if (result.telegramId) store.users.addUser('telegram', result.telegramId, result.namespace)
        return c.json(await session(secret, result))
    })
    app.post('/auth/device/challenge', async c => {
        const { deviceId } = z.object({ deviceId: opaque }).parse(await body(c))
        return c.json(mfa.challenge(deviceId))
    })
    app.post('/auth/device/refresh', async c => {
        const { challengeId, signature } = z.object({ challengeId: opaque, signature: opaque }).parse(await body(c))
        const result = mfa.refresh(challengeId, signature)
        if ('error' in result) return c.json(result, 403)
        return c.json(await session(secret, result))
    })
    app.delete('/security/runner', c => {
        const token = c.req.header('authorization')?.match(/^Bearer (hr_[\w-]+)$/)?.[1]
        const device = token && mfa.runner(token)
        if (!device) throw new MfaError('device_revoked', 401)
        mfa.revoke(device.namespace, device.deviceId, sourceIp(c))
        return c.json({ ok: true })
    })
    return app
}

export function createSecurityRoutes(store: Store) {
    const app = new Hono<WebAppEnv>()
    const mfa = store.mfa
    app.onError((error, c) => failure(c, error))
    app.get('/security', c => c.json(mfa.overview(c.get('namespace'), c.get('deviceId'))))
    app.post('/security/enroll', async c => {
        c.header('Cache-Control', 'no-store')
        const { accessToken } = z.object({ accessToken: key }).strict().parse(await body(c))
        const account = store.accounts.authenticate(accessToken)
        if (!account || account.namespace !== c.get('namespace') || account.id !== c.get('userId')) {
            throw new MfaError('invalid_member_key')
        }
        return c.json(mfa.firstSetup({
            namespace: account.namespace, userId: account.id,
            authVersion: account.authVersion, firstName: account.username
        }, sourceIp(c)))
    })
    app.post('/security/logout', c => {
        const id = c.get('deviceId')
        if (id) mfa.revoke(c.get('namespace'), id, sourceIp(c))
        return c.json({ ok: true })
    })
    for (const action of ['revoke', 'disable', 'recovery-codes'] as const) {
        app.post('/security/' + action, async c => {
            const ns = c.get('namespace')
            const current = c.get('deviceId')
            const ip = sourceIp(c)
            const input = z.object({ code: otp, id: opaque.optional(), others: z.literal(true).optional() }).parse(await body(c))
            if (!current || !mfa.validDevice(ns, current)) throw new MfaError('device_revoked', 401)
            if (action === 'revoke' && Boolean(input.id) === Boolean(input.others)) throw new MfaError('Invalid body', 400)
            mfa.stepUp(ns, ip, input.code)
            if (action === 'recovery-codes') return c.json({ recoveryCodes: mfa.regenerate(ns, ip) })
            if (action === 'disable') mfa.disable(ns, ip)
            else if (input.others) mfa.revokeOthers(ns, current, ip)
            else mfa.revoke(ns, input.id!, ip)
            return c.json({ ok: true })
        })
    }
    return app
}
