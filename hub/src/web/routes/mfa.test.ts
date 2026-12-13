import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeJwt } from 'jose'
import { createConfiguration, getConfiguration, resetConfigurationForTests } from '../../configuration'
import { issueOwnerActivation } from '../../mfaActivation'
import { Store } from '../../store'
import { base32, totp } from '../../store/mfaCrypto'
import { createWebApp } from '../server'

const key = randomBytes(32).toString('hex')
const secret = randomBytes(32)
const home = mkdtempSync(join(tmpdir(), 'hapi-mfa-'))
const database = join(home, 'hapi.db')
const previous = { HAPI_HOME: process.env.HAPI_HOME, DB_PATH: process.env.DB_PATH, HAPI_MFA_KEY_FILE: process.env.HAPI_MFA_KEY_FILE }
const now = 1_800_000_000_000
let store: Store
let app: ReturnType<typeof createWebApp>
const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const device = { deviceName: 'Phone', publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') }
const other = { ...device, deviceName: 'Tablet' }

beforeAll(async () => {
    process.env.HAPI_HOME = home
    process.env.DB_PATH = database
    delete process.env.HAPI_MFA_KEY_FILE
    resetConfigurationForTests()
    const config = await createConfiguration()
    config._setCliApiToken(key, 'env', false)
})

function initialize() {
    store = new Store(database)
    app = createWebApp({
        store, getSyncEngine: () => null, getSseManager: () => null, getVisibilityTracker: () => null,
        embeddedAssetMap: null, jwtSecret: secret, vapidPublicKey: 'fixture'
    })
}

beforeEach(() => {
    setSystemTime(now)
    initialize()
})

afterEach(() => {
    setSystemTime()
    store.close()
    for (const suffix of ['', '-shm', '-wal', '.mfa-key']) rmSync(database + suffix, { force: true })
})

afterAll(() => {
    resetConfigurationForTests(home)
    for (const [name, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
    }
    rmSync(home, { recursive: true, force: true })
})

async function call<T = Record<string, string>>(route: string, payload?: object, status = 200, token = '', headers = {}) {
    const response = await app.request('/api/' + route, {
        method: payload ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...headers },
        body: payload ? JSON.stringify(payload) : undefined
    })
    expect(response.status, route).toBe(status)
    return await response.json() as T
}

function code(secret: string) {
    const bits = [...secret].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
    return totp(Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2))), Math.floor(Date.now() / 30000))
}

function next(secret: string) {
    setSystemTime(Date.now() + 30_000)
    return code(secret)
}

async function enroll(accessToken = key, activationCode = issueOwnerActivation().activationCode) {
    const setup = await call('auth/mfa/setup', { accessToken, activationCode })
    expect(setup.uri.startsWith('otpauth://totp/')).toBe(true)
    const confirm = await call<{ recoveryCodes: string[]; confirmationId: string }>('auth/mfa/confirm',
        { setupId: setup.setupId, code: code(setup.secret) })
    expect(new Set(confirm.recoveryCodes).size).toBe(10)
    const session = await call('auth/mfa/enable', { confirmationId: confirm.confirmationId, ...device })
    return { ...setup, ...confirm, ...session, token: session.token, deviceId: session.deviceId, secret: setup.secret }
}

async function signChallenge(deviceId: string) {
    const { challengeId } = await call('auth/device/challenge', { deviceId })
    const signature = sign('sha256', Buffer.from(challengeId), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' })
    return { challengeId, signature: signature.toString('base64url') }
}

describe('mobile second factor', () => {
    it('uses the RFC 6238 SHA-1 test vector truncated to six digits', () => {
        const seed = Buffer.from('12345678901234567890')
        expect(base32(seed)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ')
        expect(totp(seed, 1)).toBe('287082')
        expect(totp(seed, Math.floor(1111111109 / 30))).toBe('081804')
    })

    it('requires a separate, expiring single-use activation and rejects legacy JWTs on enable', async () => {
        const legacy = await call('auth', { accessToken: key })
        await call('auth/mfa/setup', { accessToken: key, activationCode: 'wrong' }, 403)
        const old = issueOwnerActivation()
        setSystemTime(old.expiresAt + 1)
        await call('auth/mfa/setup', { accessToken: key, activationCode: old.activationCode }, 403)
        const { activationCode } = issueOwnerActivation()
        const account = await enroll(key, activationCode)
        await call('auth/mfa/setup', { accessToken: key, activationCode }, 403)
        await call('auth/mfa/enable', { confirmationId: account.confirmationId, ...device }, 401)
        await call('security', undefined, 401, legacy.token)
        await call('security', undefined, 200, account.token)
        const first = await call('auth', { accessToken: key }, 403)
        expect(first.error).toBe('mfa_required')
        expect(first.token).toBeUndefined()
        await call('security', undefined, 401, first.challengeId)
        await call('auth/mfa/verify', { ...device, challengeId: first.challengeId, code: code(account.secret) }, 403)
        const second = await call('auth', { accessToken: key }, 403)
        const otp = next(account.secret)
        const results = await Promise.all([first, second].map(({ challengeId }) => app.request('/api/auth/mfa/verify', {
            method: 'POST', body: JSON.stringify({ ...other, challengeId, code: otp })
        })))
        expect(results.map(r => r.status).sort()).toEqual([200, 403])
        const tablet = await results.find(r => r.ok)!.json() as { token: string; deviceId: string }
        await call('security/revoke', { id: tablet.deviceId, code: next(account.secret) }, 200, account.token)
        await call('security', undefined, 401, tablet.token)
        await call('auth/device/challenge', { deviceId: tablet.deviceId }, 401)
        await call('security', undefined, 200, account.token)
    })

    it('uses a one-time signature and a fixed 30-day deadline even across Hub restarts', async () => {
        const a = await enroll()
        const start = Date.now()
        store.close()
        initialize()
        expect(store.mfa.overview('default', a.deviceId).devices[0]?.online).toBe(true)
        const tab = store.mfa.trackConnection(a.deviceId)
        const second = store.mfa.trackConnection(a.deviceId)
        tab()
        expect(store.mfa.overview('default').devices[0]?.online).toBe(true)
        second()
        expect(store.mfa.overview('default').devices[0]?.online).toBe(false)
        const proof = await signChallenge(a.deviceId)
        const first = await call<{ expiresAt: number }>('auth/device/refresh', proof)
        expect(first.expiresAt).toBe(start + 30 * 86400000)
        await call('auth/device/refresh', proof, 401)
        await call('auth/device/refresh', { ...await signChallenge(a.deviceId), signature: 'invalid' }, 401)
        setSystemTime(first.expiresAt - 60_000)
        const later = await call('auth/device/refresh', await signChallenge(a.deviceId))
        expect(decodeJwt(later.token).exp).toBe(Math.floor(first.expiresAt / 1000))
        setSystemTime(first.expiresAt + 1)
        const expired = await call('auth/device/refresh', await signChallenge(a.deviceId), 403)
        expect(expired.error).toBe('mfa_required')
        const renewed = await call('auth/mfa/verify', { ...device, challengeId: expired.challengeId, code: code(a.secret) })
        await call('security/logout', {}, 200, renewed.token)
        await call('security', undefined, 401, renewed.token)
        await call('auth/device/challenge', { deviceId: a.deviceId }, 401)
    })

    it('rejects reused recovery codes, expires earlier devices and never re-enables an old login on disable', async () => {
        const legacy = await call('auth', { accessToken: key })
        const a = await enroll()
        const updated = await enroll(key, a.recoveryCodes[0])
        await call('security', undefined, 401, a.token)
        await call('auth/mfa/setup', { accessToken: key, activationCode: a.recoveryCodes[0] }, 403)
        await call('security/disable', { code: code(updated.secret) }, 403, updated.token)
        await call('security/disable', { code: next(updated.secret) }, 200, updated.token)
        await call('security', undefined, 401, updated.token)
        await call('security', undefined, 401, legacy.token)
        const normal = await call('auth', { accessToken: key })
        await call('security', undefined, 200, normal.token)
    })

    it('lets a member finish mandatory enrollment without an administrator or a second key entry', async () => {
        const owner = await enroll()
        const user = await call('admin/users', { username: 'customer' }, 201, owner.token)
        const member = { accessToken: user.key }
        const login = await call('auth', member, 403)
        expect(login.error).toBe('mfa_enrollment_required')
        expect(login.enrollmentId).toBeTruthy()
        expect(login.token).toBeUndefined()
        await call('security', undefined, 401, login.enrollmentId)
        const runner = await call('auth', { ...member, client: 'runner', machineId: 'mac' }, 403)
        expect(runner.enrollmentId).toBeUndefined()
        const request = { enrollmentId: login.enrollmentId }
        await call('auth/mfa/setup', { ...request, accessToken: key }, 400)
        const setup = await call('auth/mfa/setup', request)
        await call('auth/mfa/setup', request, 401)
        const confirmation = await call('auth/mfa/confirm', { setupId: setup.setupId, code: code(setup.secret) })
        expect(confirmation.recoveryCodes).toHaveLength(10)
        // Another tab can start, but neither tab has access and only one can commit.
        const second = await call('auth', member, 403)
        const another = await call('auth/mfa/setup', { enrollmentId: second.enrollmentId })
        const pending = await call('auth/mfa/confirm', { setupId: another.setupId, code: code(another.secret) })
        const stale = await call('auth', member, 403)
        const session = await call('auth/mfa/enable', { confirmationId: confirmation.confirmationId, ...device })
        await call('auth/mfa/enable', { confirmationId: pending.confirmationId, ...other }, 401)
        await call('auth/mfa/setup', { enrollmentId: stale.enrollmentId }, 401)
        await call('security/enroll', member, 403, session.token)
        await call('admin/users', undefined, 403, session.token)
        const again = await call('auth', member, 403)
        expect(again.error).toBe('mfa_required')
        expect(again.enrollmentId).toBeUndefined()
        await call('auth/mfa/setup', { enrollmentId: again.challengeId }, 401)
        await call('auth/mfa/verify', { challengeId: again.challengeId, ...other, code: next(setup.secret) })
        const recovery = await call('auth/mfa/setup', { ...member, activationCode: confirmation.recoveryCodes[0] })
        expect(recovery.setupId).toBeTruthy()
    })

    it('restricts opt-in to the active member with their own key, never the owner or a previous enrollment', async () => {
        const user = store.accounts.create('opt-in')!
        const otherMember = store.accounts.create('other')!
        const login = await call('auth', { accessToken: user.key })
        const owner = await call('auth', { accessToken: key })
        expect((await call<{ canSelfEnroll: boolean }>('security', undefined, 200, login.token)).canSelfEnroll).toBe(true)
        expect((await call<{ canSelfEnroll: boolean }>('security', undefined, 200, owner.token)).canSelfEnroll).toBe(false)
        await call('auth/mfa/setup', { accessToken: key }, 400)
        await call('security/enroll', { accessToken: key }, 403, owner.token)
        await call('security/enroll', { accessToken: otherMember.key }, 403, login.token)
        const proof = { accessToken: user.key }
        await call('security/enroll', proof, 401)
        const setup = await call('security/enroll', proof, 200, login.token)
        const confirmed = await call('auth/mfa/confirm', { setupId: setup.setupId, code: code(setup.secret) })
        const session = await call('auth/mfa/enable', { confirmationId: confirmed.confirmationId, ...device })
        await call('security', undefined, 401, login.token)
        await call('security/disable', { code: next(setup.secret) }, 200, session.token)
        const newLogin = await call('auth', proof)
        expect((await call<{ canSelfEnroll: boolean }>('security', undefined, 200, newLogin.token)).canSelfEnroll).toBe(false)
        await call('security/enroll', proof, 403, newLogin.token)
    })

    it('invalidates unused enrollment tickets on timeout, key reset and account disable', async () => {
        await enroll()
        const user = store.accounts.create('expires')!
        async function ticket(accessToken: string) {
            const { enrollmentId } = await call('auth', { accessToken }, 403)
            return { enrollmentId }
        }
        const expired = await ticket(user.key)
        setSystemTime(now + 300_001)
        await call('auth/mfa/setup', expired, 401)
        const stale = await ticket(user.key)
        const changed = store.accounts.change(user.id, 'reset-key')!
        await call('auth/mfa/setup', stale, 401)
        const last = await ticket(changed.key!)
        store.accounts.change(user.id, 'disable')
        await call('auth/mfa/setup', last, 401)
    })

    it('retains opt-in for existing members and gates newly created accounts even before first setup', async () => {
        const prior = store.accounts.create('prior')!
        const owner = await enroll()
        await call('auth', { accessToken: prior.key })
        const user = await call('admin/users', { username: 'member' }, 201, owner.token)
        for (const body of [{ accessToken: user.key }, { accessToken: user.key, machineId: 'host', client: 'runner' }]) {
            expect((await call('auth', body, 403)).error).toBe('mfa_enrollment_required')
        }
        const endpoint = 'admin/users/' + user.id
        await call(endpoint + '/activation', {}, 403, owner.token)
        const activation = await call(endpoint + '/activation', { code: next(owner.secret) }, 200, owner.token)
        const member = await enroll(user.key, activation.activationCode)
        await call('admin/users', undefined, 403, member.token)
        await call('security/revoke', { id: owner.deviceId, code: next(member.secret) }, 404, member.token)
        await call('security', undefined, 200, owner.token)
        await call(endpoint + '/reset-key', {}, 403, owner.token)
        await call(endpoint + '/reset-key', {}, 200, owner.token, { 'X-Hapi-TOTP': next(owner.secret) })
        await call('security', undefined, 401, member.token)
        await call('auth', { accessToken: user.key }, 401)
    })

    it('rate limits across challenges and limits runner JWT to approved helper routes', async () => {
        const owner = await enroll()
        const body = { accessToken: key, client: 'runner', machineId: 'test-mac' }
        for (let i = 0; i < 5; i++) {
            const { challengeId } = await call('auth', body, 403)
            await call('auth/mfa/verify', { machineId: body.machineId, deviceName: 'Mac', challengeId, code: code(owner.secret) }, 403)
        }
        const attempt = async (status: number) => {
            const { challengeId } = await call('auth', body, 403)
            return call('auth/mfa/verify', { machineId: body.machineId, deviceName: 'Mac', challengeId, code: code(owner.secret) }, status)
        }
        setSystemTime(now + 60_000)
        await attempt(429)
        setSystemTime(now + 960_000)
        const { runnerToken } = await attempt(200)
        await call('auth', { accessToken: runnerToken }, 401)
        const jwt = await call('auth', { runnerToken })
        await call('security', undefined, 403, jwt.token)
        await call('admin/users', undefined, 403, jwt.token)
        await call('security/revoke', { others: true, code: next(owner.secret) }, 200, owner.token)
        await call('auth', { runnerToken }, 401)
        await call('security', undefined, 401, jwt.token)
    })

    it('requires step-up for Passkey management and invalidates previously issued recovery codes', async () => {
        const owner = await enroll()
        const missing = await call('passkey/register/options', { client: 'native' }, 403, owner.token)
        expect(missing.error).toBe('mfa_step_up_required')
        const updated = await call<{ recoveryCodes: string[] }>('security/recovery-codes', { code: next(owner.secret) }, 200, owner.token)
        expect(updated.recoveryCodes).toHaveLength(10)
        await call('auth/mfa/setup', { accessToken: key, activationCode: owner.recoveryCodes[0] }, 403)
        const recovered = await enroll(key, updated.recoveryCodes[0])
        await call('security', undefined, 200, recovered.token)
    })

    it('delays Telegram binding until phone verification, then gates Telegram sign-in too', async () => {
        const owner = await enroll()
        const config = getConfiguration()
        const before = { telegramEnabled: config.telegramEnabled, telegramBotToken: config.telegramBotToken }
        const bot = 'test-only-bot'
        Object.assign(config, { telegramEnabled: true, telegramBotToken: bot })
        try {
            const auth_date = String(Math.floor(Date.now() / 1000))
            const user = JSON.stringify({ id: 42, first_name: 'Tester' })
            const botKey = createHmac('sha256', 'WebAppData').update(bot).digest()
            const hash = createHmac('sha256', botKey).update('auth_date=' + auth_date + '\nuser=' + user).digest('hex')
            const initData = new URLSearchParams({ auth_date, user, hash }).toString()
            const required = await call('bind', { initData, accessToken: key }, 403)
            expect(required.error).toBe('mfa_required')
            expect(store.users.getUser('telegram', '42')).toBeFalsy()
            await call('auth/mfa/verify', { ...other, challengeId: required.challengeId, code: next(owner.secret) })
            expect(store.users.getUser('telegram', '42')?.namespace).toBe('default')
            expect((await call('auth', { initData }, 403)).error).toBe('mfa_required')
        } finally {
            Object.assign(config, before)
        }
    })

    it('upgrades v40 in place and never persists plaintext seeds, enrollment codes, or recovery codes', async () => {
        const session = store.sessions.getOrCreateSession('v40', { path: '/v40' }, null, 'default')
        store.close()
        const db = new Database(database)
        db.exec(`ALTER TABLE push_subscriptions DROP COLUMN auth_device_id;
            ALTER TABLE fcm_devices DROP COLUMN auth_device_id;
            DROP TABLE mfa_accounts; DROP TABLE mfa_devices; DROP TABLE mfa_recovery;
            DROP TABLE mfa_challenges; DROP TABLE mfa_events; DROP TABLE mfa_limits; PRAGMA user_version=40;`)
        db.close()
        initialize()
        expect(store.sessions.getSessionByNamespace(session.id, 'default')).toBeTruthy()
        const { activationCode } = issueOwnerActivation()
        const account = await enroll(key, activationCode)
        store.close()
        if (process.platform !== 'win32') expect(statSync(database + '.mfa-key').mode & 0o777).toBe(0o600)
        const bytes = readFileSync(database)
        for (const credential of [account.secret, activationCode, ...account.recoveryCodes, account.confirmationId]) {
            expect(bytes.includes(credential)).toBe(false)
        }
        renameSync(database + '.mfa-key', database + '.mfa-key.backup')
        expect(() => new Store(database)).toThrow()
        renameSync(database + '.mfa-key.backup', database + '.mfa-key')
        initialize()
        await call('security', undefined, 200, account.token)
    })
})
