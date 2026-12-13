import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SignJWT } from 'jose'
import { createConfiguration, resetConfigurationForTests } from '../configuration'
import { Store } from '../store'
import { totp } from '../store/mfaCrypto'
import { createCliRoutes } from '../web/routes/cli'
import { RawSocketIOClient } from '../web/testHelpers/rawSocketIOClient'
import { SSEManager } from '../sse/sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { SyncEngine } from '../sync/syncEngine'
import { createSocketServer } from './server'
import { watchDeviceExpiry } from './deviceAuth'

const ownerKey = 'test-owner-key'
const secret = randomBytes(32)
const clients: RawSocketIOClient[] = []
const oldHome = process.env.HAPI_HOME
let home: string
let store: Store
let server: ReturnType<typeof Bun.serve>
let engine: SyncEngine
let streams: SSEManager
let cli: ReturnType<typeof createCliRoutes>

beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'hapi-auth-devices-'))
    process.env.HAPI_HOME = home
    resetConfigurationForTests()
    const config = await createConfiguration()
    config._setCliApiToken(ownerKey, 'env', false)
})
beforeEach(() => {
    store = new Store(':memory:')
    const sockets = createSocketServer({ store, jwtSecret: secret })
    const handler = sockets.engine.handler()
    server = Bun.serve({
        hostname: '127.0.0.1', port: 0, websocket: handler.websocket,
        fetch: (req, srv) => handler.fetch(req, srv as never)
    } as Parameters<typeof Bun.serve>[0])
    streams = new SSEManager(30_000, new VisibilityTracker())
    store.mfa.onRevoke((ns, did) => streams.disconnectNamespace(ns, did))
    engine = new SyncEngine(store, sockets.io, sockets.rpcRegistry, streams)
    cli = createCliRoutes(() => engine, undefined, store.accounts, store.mfa)
})
afterEach(() => {
    for (const client of clients.splice(0)) client.close()
    server.stop(true)
    engine.stop()
    streams.stop()
    store.close()
})
afterAll(() => {
    resetConfigurationForTests(home)
    if (oldHome === undefined) delete process.env.HAPI_HOME
    else process.env.HAPI_HOME = oldHome
    rmSync(home, { recursive: true, force: true })
})

function enroll() {
    const account = { namespace: 'default', userId: 42 }
    const { activationCode } = store.mfa.activation(account.namespace)
    const setup = store.mfa.setup(account, activationCode, 'local')
    const bits = [...setup.secret].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('')
    const seed = Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)))
    const step = Math.floor(Date.now() / 30_000)
    const confirm = store.mfa.confirm(setup.setupId, totp(seed, step - 1), 'local')
    const publicKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey
        .export({ format: 'der', type: 'spki' }).toString('base64url')
    const web = store.mfa.enable(confirm.confirmationId, { deviceName: 'Web', publicKey }, 'local')
    const machineId = 'mac-a'
    const challenge = store.mfa.login({ ...account, machineId })
    const runner = store.mfa.verify(challenge.challengeId!, totp(seed, step), { machineId, deviceName: 'Runner' }, 'local')
    if (!runner.runnerToken) throw new Error('Expected runner credential')
    return { web, runner: { deviceId: runner.deviceId, runnerToken: runner.runnerToken } }
}

function request(path: string, token: string, body?: unknown) {
    return cli.request(path, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body)
    })
}

async function connect(channel: 'cli' | 'terminal', auth: object, denied = false) {
    const client = new RawSocketIOClient('ws://127.0.0.1:' + server.port + '/socket.io/?EIO=4&transport=websocket')
    clients.push(client)
    await client.waitForOpen()
    await client.waitForFrame(f => f.startsWith('0{'))
    client.send('40/' + channel + ',' + JSON.stringify(auth))
    const frame = await client.waitForFrame(f => f.startsWith('40/') || f.startsWith('44/'))
    expect(frame.startsWith((denied ? '44/' : '40/') + channel + ',')).toBe(true)
    return client
}

function jwt(did?: string, runner?: boolean) {
    return new SignJWT({ uid: 42, ns: 'default', did, runner }).setProtectedHeader({ alg: 'HS256' })
        .setIssuedAt().setExpirationTime('4h').sign(secret)
}

describe('verified devices across transports', () => {
    it('drops legacy connections, rejects bare keys and restricts a runner to its own machine and sessions', async () => {
        const old = await connect('cli', { token: ownerKey })
        const oldTerminal = await connect('terminal', { token: await jwt() })
        const { runner } = enroll()
        await old.waitForFrame(f => f === '41/cli,')
        await oldTerminal.waitForFrame(f => f === '41/terminal,')
        const token = runner.runnerToken
        const blocked = await request('/features', ownerKey)
        expect(blocked.status).toBe(403)
        expect(await blocked.json()).toEqual({ error: 'mfa_required' })
        await connect('cli', { token: ownerKey }, true)
        await connect('terminal', { token: await jwt() }, true)
        await connect('terminal', { token: await jwt(runner.deviceId, true) }, true)
        const metadata = { host: 'Mac', platform: 'darwin', happyCliVersion: '0.37.3' }
        const session = { host: 'Mac', path: '/work', machineId: 'mac-a', flavor: 'codex' }
        const created = await request('/sessions', token, { tag: 'first', machine: { id: 'mac-a', metadata }, metadata: session })
        expect(created.status).toBe(200)
        const { session: own } = await created.json() as { session: { id: string } }
        expect((await request('/sessions/' + own.id, token)).status).toBe(200)
        expect((await request('/machines/mac-a', token)).status).toBe(200)
        expect((await request('/machines', token, { id: 'mac-b', metadata })).status).toBe(403)
        engine.getOrCreateMachine('mac-b', metadata, null, 'default')
        const other = engine.getOrCreateSession('second', { ...session, machineId: 'mac-b' }, null, 'default')
        for (const path of ['/machines/mac-b', '/sessions/' + other.id, '/sessions/' + other.id + '/messages?afterSeq=0',
            '/sessions/resumable?machineId=mac-b']) {
            expect((await request(path, token)).status).toBe(403)
        }
        expect((await request('/sessions', token, { tag: 'second', metadata: session })).status).toBe(403)
        expect((await request('/sessions', token, { tag: 'stub', adopt: true, id: other.id, metadata: session })).status).toBe(403)
        await connect('cli', { token, machineId: 'mac-b' }, true)
        await connect('cli', { token, sessionId: other.id }, true)
        const socket = await connect('cli', { token, machineId: 'mac-a' })
        const child = await connect('cli', { token, sessionId: own.id })
        socket.send('42/cli,' + JSON.stringify(['machine-alive', { machineId: 'mac-b', time: Date.now() }]))
        await socket.waitForFrame(f => f.includes('access-denied'))
        child.send('42/cli,' + JSON.stringify(['session-alive', { sid: other.id, time: Date.now() }]))
        await child.waitForFrame(f => f.includes('access-denied'))
        store.mfa.revoke('default', runner.deviceId, 'local')
        await socket.waitForFrame(f => f === '41/cli,')
        await child.waitForFrame(f => f === '41/cli,')
        expect((await request('/features', token)).status).toBe(401)
        await connect('cli', { token }, true)
    })

    it('unsubscribes only the revoked device and stops web and native pushes', async () => {
        const subscription = { endpoint: 'https://example.com/test', p256dh: 'key', auth: 'auth' }
        const native = { token: 'native', deviceId: 'untrusted-client-id', platform: 'phone' as const }
        store.push.addPushSubscription('default', subscription)
        store.fcm.upsertDevice('default', native)
        const { web, runner } = enroll()
        expect(store.fcm.getDevicesByNamespace('default')).toHaveLength(0)
        expect(store.push.getPushSubscriptionsByNamespace('default')).toHaveLength(0)
        store.push.addPushSubscription('default', subscription, web.deviceId)
        store.fcm.upsertDevice('default', native, web.deviceId)
        expect(store.fcm.getDevicesByNamespace('default', ['phone'])).toHaveLength(1)
        expect(store.push.getPushSubscriptionsByNamespace('default')).toHaveLength(1)
        const token = await jwt(web.deviceId)
        const terminal = await connect('terminal', { token })
        for (const deviceId of [web.deviceId, 'another-browser']) {
            streams.subscribe({ id: deviceId, namespace: 'default', deviceId, send() {}, sendHeartbeat() {} })
        }
        store.mfa.revoke('default', web.deviceId, 'local')
        expect(streams.hasSubscription(web.deviceId)).toBe(false)
        expect(streams.hasSubscription('another-browser')).toBe(true)
        await terminal.waitForFrame(f => f === '41/terminal,')
        await connect('terminal', { token }, true)
        expect((await request('/features', runner.runnerToken)).status).toBe(200)
        expect(store.fcm.getDevicesByNamespace('default')).toHaveLength(0)
        expect(store.push.getPushSubscriptionsByNamespace('default')).toHaveLength(0)
    })

    it('expires a live stream, handles 30-day windows without timer overflow, and cancels timers on disconnect', async () => {
        const now = Date.now()
        const end = new Map([['long', now + 30 * 86400_000], ['short', now + 15], ['cancel', now + 15]])
        const mfa = { deviceExpiry: (id: string) => end.get(id) ?? null } as Store['mfa']
        const closed: string[] = []
        const stop = watchDeviceExpiry(mfa, 'long', () => closed.push('long'))
        watchDeviceExpiry(mfa, 'short', () => closed.push('short'))
        watchDeviceExpiry(mfa, 'cancel', () => closed.push('cancel'))()
        await Bun.sleep(45)
        stop()
        expect(closed).toEqual(['short'])
    })
})
