import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createConfiguration, resetConfigurationForTests } from '../configuration'
import { Store } from '../store'
import { createSocketServer } from '../socket/server'
import { SSEManager } from '../sse/sseManager'
import { VisibilityTracker } from '../visibility/visibilityTracker'
import { SyncEngine } from '../sync/syncEngine'
import { createWebApp } from './server'
import { signWebJwt } from './authTokens'
import { verifyWebJwt } from './middleware/auth'
import { RawSocketIOClient } from './testHelpers/rawSocketIOClient'

const ownerKey = 'owner-test-key'
const secret = randomBytes(32)
const clients: RawSocketIOClient[] = []
const oldHome = process.env.HAPI_HOME
let home: string
let store: Store
let app: ReturnType<typeof createWebApp>
let wsServer: ReturnType<typeof Bun.serve>
let sync: SyncEngine
let sse: SSEManager
let owner: string

beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'hapi-accounts-'))
    process.env.HAPI_HOME = home
    resetConfigurationForTests()
    const config = await createConfiguration()
    config._setCliApiToken(ownerKey, 'env', false)
})

beforeEach(async () => {
    store = new Store(':memory:')
    const visibility = new VisibilityTracker()
    sse = new SSEManager(30_000, visibility)
    store.accounts.onRevoke(ns => sse.disconnectNamespace(ns))
    const sockets = createSocketServer({
        store, jwtSecret: secret, onMachineAlive: data => sync.handleMachineAlive(data),
        getSession: id => sync.getSession(id) ?? null
    })
    const handler = sockets.engine.handler()
    wsServer = Bun.serve({ hostname: '127.0.0.1', port: 0,
        fetch: (req, server) => handler.fetch(req, server as never),
        websocket: handler.websocket
    } as Parameters<typeof Bun.serve>[0])
    sync = new SyncEngine(store, sockets.io, sockets.rpcRegistry, sse)
    app = createWebApp({
        store, getSyncEngine: () => sync, getSseManager: () => sse, getVisibilityTracker: () => visibility,
        embeddedAssetMap: null, jwtSecret: secret, vapidPublicKey: 'fixture'
    })
    owner = await login(ownerKey)
})

afterEach(() => {
    for (const client of clients.splice(0)) client.close()
    wsServer.stop(true)
    sync.stop()
    sse.stop()
    store.close()
})
afterAll(() => {
    resetConfigurationForTests(home)
    if (oldHome) process.env.HAPI_HOME = oldHome
    else delete process.env.HAPI_HOME
    rmSync(home, { recursive: true, force: true })
})

function request(path: string, token = '', body?: unknown) {
    return app.request(path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body)
    })
}
async function login(accessToken: string) {
    const res = await request('/api/auth', '', { accessToken })
    expect(res.status).toBe(200)
    return ((await res.json()) as { token: string }).token
}
async function member(username: string) {
    const created = await request('/api/admin/users', owner, { username })
    expect(created.status).toBe(201)
    expect(created.headers.get('cache-control')).toBe('no-store')
    const { id, key } = await created.json() as { id: number; key: string }
    const jwt = await login(key)
    const namespace = store.accounts.authenticate(key)!.namespace
    return { id, key, jwt, namespace }
}
async function connect(channel: 'cli' | 'terminal', auth: object, denied = false) {
    const client = new RawSocketIOClient('ws://127.0.0.1:' + wsServer.port + '/socket.io/?EIO=4&transport=websocket')
    clients.push(client)
    await client.waitForOpen()
    await client.waitForFrame(f => f.startsWith('0{'))
    client.send('40/' + channel + ',' + JSON.stringify(auth))
    const frame = await client.waitForFrame(f => f.startsWith('40/') || f.startsWith('44/'))
    expect(frame.startsWith((denied ? '44/' : '40/') + channel + ',')).toBe(true)
    return client
}
async function register(key: string, machineId: string, name: string) {
    const metadata = { host: name, platform: 'darwin', happyCliVersion: '0.37.3' }
    const res = await request('/cli/sessions', key, {
        tag: 'same-tag', machine: { id: machineId, metadata },
        metadata: { host: name, name, path: '/work', machineId, flavor: 'codex' }
    })
    expect(res.status).toBe(200)
    return (await res.json() as { session: { id: string } }).session.id
}

describe('one hub, independent accounts', () => {
    it('issues opaque keys once, enforces roles and rejects namespace selection across transports', async () => {
        const a = await member('Alice')
        const b = await member('张三')
        // An omitted account store must fail closed for every member credential.
        await expect(verifyWebJwt(a.jwt, secret)).rejects.toThrow('Revoked account')
        expect(a.id).not.toBe(b.id)
        expect(a.namespace).not.toBe(b.namespace)
        expect((await request('/api/admin/users', owner, { username: 'alice' })).status).toBe(409)
        expect((await request('/api/admin/users', owner, { username: 'default' })).status).toBe(400)
        const users = await (await request('/api/admin/users', owner)).text()
        expect(users).toContain('Alice')
        for (const value of [a.key, 'key_hash', 'authVersion', 'namespace']) expect(users).not.toContain(value)
        for (const key of [ownerKey + ':alice', a.key + ':default', a.key + ':' + b.namespace, a.key.slice(0, -2)]) {
            expect((await request('/api/auth', '', { accessToken: key })).status).toBe(401)
            expect((await request('/cli/features', key)).status).toBe(401)
            await connect('cli', { token: key }, true)
        }
        for (const path of ['admin/users', 'passkeys', 'storage/sqlite', 'usage/quotas', 'push/vapid-public-key', 'voice/voices']) {
            expect((await request('/api/' + path, a.jwt)).status).toBe(403)
        }
        for (const action of ['enable', 'disable', 'reset-key']) {
            expect((await request('/api/admin/users/' + b.id + '/' + action, a.jwt, {})).status).toBe(403)
        }
        expect((await request('/api/admin/users', a.jwt, { username: 'intruder' })).status).toBe(403)
        expect((await request('/api/bind', '', { initData: 'invalid', accessToken: a.key })).status).toBe(401)
        for (const token of [await signWebJwt(secret, a.id, a.namespace), await signWebJwt(secret, b.id, a.namespace, 1)]) {
            expect((await request('/api/sessions', token)).status).toBe(401)
            await connect('terminal', { token }, true)
        }
    })

    it('keeps session lists, messages, files, approvals and machine identities private in both directions', async () => {
        const a = await member('Alice')
        const b = await member('Bob')
        const id = await register(a.key, 'mac-a', 'a-only')
        const other = await register(b.key, 'mac-b', 'b-only')
        expect(id).not.toBe(other)
        expect((await request('/api/sessions', a.jwt)).status).toBe(200)
        const list = await (await request('/api/sessions', a.jwt)).text()
        expect(list).toContain(id)
        expect(list).not.toContain(other)
        for (const jwt of [a.jwt, owner]) {
            for (const suffix of ['', '/messages', '/file?path=x', '/git-status']) {
                expect((await request('/api/sessions/' + other + suffix, jwt)).status).toBe(403)
            }
            for (const suffix of ['/messages', '/permissions/one/approve']) {
                expect((await request('/api/sessions/' + other + suffix, jwt, { text: 'blocked' })).status).toBe(403)
            }
            expect((await request('/api/events?sessionId=' + other, jwt)).status).toBe(403)
            expect((await request('/api/machines/mac-b/list-directory', jwt, { path: '/' })).status).toBe(403)
            expect((await request('/api/machines/mac-b/spawn', jwt, {})).status).toBe(403)
        }
        expect((await request('/api/sessions/' + id, b.jwt)).status).toBe(403)
        expect((await request('/cli/sessions/' + id, b.key)).status).toBe(403)
        expect((await request('/cli/machines', b.key, { id: 'mac-a', metadata: {} })).status).toBe(403)
        expect((await request('/cli/sessions', b.key, { tag: 'bad', metadata: { machineId: 'mac-a' } })).status).toBe(403)
        expect((await request('/api/sessions/' + id + '/title-suggestion', a.jwt, {})).status).toBe(403)
        await connect('cli', { token: b.key, sessionId: id }, true)
        await connect('cli', { token: a.key, machineId: 'mac-b' }, true)
        sync.handleSessionAlive({ sid: id, time: Date.now() })
        const terminal = await connect('terminal', { token: b.jwt })
        terminal.send('42/terminal,' + JSON.stringify(['terminal:create', { sessionId: id, terminalId: 'test', cols: 80, rows: 24 }]))
        await terminal.waitForFrame(f => f.startsWith('42/terminal,["terminal:error"'))
    })

    it('routes desktop answers within the signed-in account and requires an explicit Runner status', async () => {
        const a = await member('Alice')
        const b = await member('Bob')
        const questionId = JSON.stringify(['request_user_input_async', 'call-1', 0])
        const id = 'codex-async-question:' + JSON.stringify(['thread', questionId])
        const session = sync.getOrCreateSession('desktop', {
            path: '/work', host: 'Mac', flavor: 'codex', codexSessionId: 'thread',
            codexDesktop: { home: 'a'.repeat(64), createdAt: 1, updatedAt: 2, mode: 'view' }
        }, { requests: { [id]: { tool: 'request_user_input', toolCallId: id, desktopAnswer: 'ready',
            arguments: { isBlocking: false, questions: [{ id: questionId, question: 'Which option?' }] } } } }, a.namespace)
        sync.handleSessionAlive({ sid: session.id, time: Date.now() })
        const path = '/api/sessions/' + session.id + '/permissions/' + encodeURIComponent(id) + '/answer'
        const answers = { [questionId]: { answers: ['A'] } }
        expect((await request(path, 'invalid', { answers })).status).toBe(401)
        for (const jwt of [owner, b.jwt]) expect((await request(path, jwt, { answers })).status).toBe(403)
        expect((await request(path, a.jwt, { answers })).status).toBe(503)

        const client = await connect('cli', { token: a.key, sessionId: session.id })
        const method = session.id + ':answer-desktop-question'
        client.send('42/cli,' + JSON.stringify(['rpc-register', { method }]))
        client.send('42/cli,7["ping"]')
        await client.waitForFrame(f => f.startsWith('43/cli,7'))
        const send = async (reply: unknown) => {
            const response = request(path, a.jwt, { answers })
            const frame = await client.waitForFrame(f => f.includes('"rpc-request"'))
            const [, ack, data] = frame.match(/^42\/cli,(\d+)(\[.*)$/)!
            expect(JSON.parse(data)).toEqual(['rpc-request', { method, params: JSON.stringify({ id, answers }) }])
            client.send('43/cli,' + ack + JSON.stringify([JSON.stringify(reply)]))
            return response
        }
        for (const status of ['sending', 'queued', 'unconfirmed', 'resolved']) {
            const result = { ok: true, status }
            expect(await (await send(result)).json()).toEqual(result)
        }
        for (const invalid of [null, { ok: true }, { ok: true, status: 'accepted' }]) {
            const response = await send(invalid)
            expect(response.status).toBe(503)
            expect(await response.json()).toMatchObject({ code: 'operation_unconfirmed' })
        }
        const stale = await send({ error: 'Already answered', code: 'permission_request_inactive' })
        expect(stale.status).toBe(409)
        expect(await stale.json()).toMatchObject({ code: 'permission_request_inactive' })
    })

    it('rejects RPC hijacking and revokes live sockets, SSE, old JWTs and keys only for the affected account', async () => {
        const a = await member('Alice')
        const b = await member('Bob')
        const id = await register(a.key, 'mac-a', 'first')
        await register(b.key, 'mac-b', 'second')
        const runner = await connect('cli', { token: a.key, machineId: 'mac-a' })
        const terminal = await connect('terminal', { token: a.jwt })
        const other = await connect('cli', { token: b.key, machineId: 'mac-b' })
        const registerMethod = (machine: string) => '42/cli,' + JSON.stringify(['rpc-register', { method: machine + ':list-directory' }])
        runner.send(registerMethod('mac-a'))
        other.send(registerMethod('mac-a'))
        await other.waitForFrame(f => f.startsWith('42/cli,["error"'))
        const directory = request('/api/machines/mac-a/list-directory', a.jwt, { path: '/work' })
        const rpc = await runner.waitForFrame(f => f.includes('"rpc-request"'))
        const ack = rpc.match(/^42\/cli,(\d+)\[/)![1]
        runner.send('43/cli,' + ack + JSON.stringify([JSON.stringify({ success: true, entries: [] })]))
        expect((await directory).status).toBe(200)
        const events: string[] = []
        let closed = false
        sse.subscribe({ id: 'stream', namespace: a.namespace, all: true, sessionId: null, machineId: null,
            visibility: 'visible', send: event => { events.push(event.type) }, sendHeartbeat() {}, close: () => { closed = true } })
        sse.broadcast({ type: 'session-updated', sessionId: id, namespace: b.namespace })
        expect(events).toEqual([])
        sse.broadcast({ type: 'session-updated', sessionId: id, namespace: a.namespace })
        expect(events).toEqual(['session-updated'])
        const change = (action: string) => request('/api/admin/users/' + a.id + '/' + action, owner, {})
        expect((await change('disable')).status).toBe(200)
        expect(closed).toBe(true)
        expect(sse.hasSubscription('stream')).toBe(false)
        await runner.waitForFrame(f => f === '41/cli,')
        await terminal.waitForFrame(f => f === '41/terminal,')
        expect((await request('/api/auth', '', { accessToken: a.key })).status).toBe(401)
        expect((await request('/cli/features', a.key)).status).toBe(401)
        expect((await request('/api/sessions', b.jwt)).status).toBe(200)
        other.send(registerMethod('mac-a'))
        await other.waitForFrame(f => f.startsWith('42/cli,["error"'))
        expect((await change('enable')).status).toBe(200)
        expect((await request('/api/sessions', a.jwt)).status).toBe(401)
        const renewed = await login(a.key)
        expect((await request('/api/sessions/' + id, renewed)).status).toBe(200)
        const reconnected = await connect('cli', { token: a.key, machineId: 'mac-a' })
        const newTerminal = await connect('terminal', { token: renewed })
        const replacement = await (await change('reset-key')).json() as { key: string }
        await reconnected.waitForFrame(f => f === '41/cli,')
        await newTerminal.waitForFrame(f => f === '41/terminal,')
        expect((await request('/api/sessions', renewed)).status).toBe(401)
        await connect('terminal', { token: renewed }, true)
        await connect('cli', { token: a.key }, true)
        expect((await request('/api/sessions/' + id, await login(replacement.key))).status).toBe(200)
        expect((await change('disable')).status).toBe(200)
        const disabledReset = await (await change('reset-key')).json() as { key: string }
        expect((await request('/api/auth', '', { accessToken: disabledReset.key })).status).toBe(401)
        expect((await change('enable')).status).toBe(200)
        expect((await request('/api/auth', '', { accessToken: replacement.key })).status).toBe(401)
        expect((await request('/api/sessions/' + id, await login(disabledReset.key))).status).toBe(200)
    })
})
