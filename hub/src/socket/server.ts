import { Server as Engine } from '@socket.io/bun-engine'
import { Server, type DefaultEventsMap } from 'socket.io'
import { verifyWebJwt } from '../web/middleware/auth'
import type { Store } from '../store'
import { getConfiguration } from '../configuration'
import { authenticateCli, matchesRunner, watchDeviceExpiry } from './deviceAuth'
import { registerCliHandlers } from './handlers/cli'
import { registerTerminalHandlers } from './handlers/terminal'
import { RpcRegistry } from './rpcRegistry'
import { SOCKET_MAX_HTTP_BUFFER_SIZE } from './socketLimits'
import type { BackgroundTask } from '@hapi/protocol/types'
import type { SyncEvent } from '../sync/syncEngine'
import { TerminalRegistry } from './terminalRegistry'
import { clearUserTerminalBuffer } from './userTerminalBuffer'
import type { CliSocketWithData, SocketData, SocketServer } from './socketTypes'

const DEFAULT_IDLE_TIMEOUT_MS = 15 * 60_000
const DEFAULT_MAX_TERMINALS = 4

function resolveEnvNumber(name: string, fallback: number): number {
    const raw = process.env[name]
    if (!raw) {
        return fallback
    }
    const parsed = Number.parseInt(raw, 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export type SocketServerDeps = {
    store: Store
    jwtSecret: Uint8Array
    corsOrigins?: string[]
    getSession?: (sessionId: string) => { active: boolean; namespace: string } | null
    onWebappEvent?: (event: SyncEvent) => void
    onSessionAlive?: (payload: { sid: string; time: number; thinking?: boolean; mode?: 'local' | 'remote' }) => void
    onSessionReady?: (payload: { sid: string; time: number }) => void
    onSessionEnd?: (payload: { sid: string; time: number }) => void
    onMachineAlive?: (payload: { machineId: string; time: number; health?: unknown; desktopActivity?: unknown }) => void
    onSessionChildExited?: (payload: { machineId: string; sid: string; pid: number; processStartMarker?: string; time: number; namespace: string }) => void
    onBackgroundTasks?: (sessionId: string, tasks: BackgroundTask[]) => void
    onSessionActivity?: (sessionId: string, updatedAt: number) => void
    onAgentProgress?: (sessionId: string, at: number) => void
    onSweepImmediateQueued?: (sessionId: string, now: number) => void
    onMessagesConsumed?: (sessionId: string) => void
}

export function createSocketServer(deps: SocketServerDeps): {
    io: SocketServer
    engine: Engine
    rpcRegistry: RpcRegistry
} {
    const configuration = getConfiguration()
    const corsOrigins = deps.corsOrigins ?? configuration.corsOrigins
    const allowAllOrigins = corsOrigins.includes('*')
    const corsOriginOption = allowAllOrigins ? '*' : corsOrigins
    const corsOptions = {
        origin: corsOriginOption,
        methods: ['GET', 'POST'],
        credentials: false
    }

    const io = new Server<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, SocketData>({
        cors: corsOptions,
        maxHttpBufferSize: SOCKET_MAX_HTTP_BUFFER_SIZE
    })

    const engine = new Engine({
        path: '/socket.io/',
        cors: corsOptions,
        maxHttpBufferSize: SOCKET_MAX_HTTP_BUFFER_SIZE,
        allowRequest: async (req) => {
            const origin = req.headers.get('origin')
            if (!origin || allowAllOrigins || corsOrigins.includes(origin)) {
                return
            }
            throw 'Origin not allowed'
        }
    })
    io.bind(engine)

    const rpcRegistry = new RpcRegistry()
    const idleTimeoutMs = resolveEnvNumber('HAPI_TERMINAL_IDLE_TIMEOUT_MS', DEFAULT_IDLE_TIMEOUT_MS)
    const maxTerminals = resolveEnvNumber('HAPI_TERMINAL_MAX_TERMINALS', DEFAULT_MAX_TERMINALS)
    const maxTerminalsPerSocket = maxTerminals
    const maxTerminalsPerSession = maxTerminals
    const cliNs = io.of('/cli')
    const terminalNs = io.of('/terminal')
    const terminalRegistry = new TerminalRegistry({
        idleTimeoutMs,
        // Release the per-terminal scrollback buffer whenever a terminal is
        // genuinely removed (close / idle / CLI gone) so it
        // doesn't accumulate in the hub for the process's life. Reconnect
        // re-registers skip this (remove(id, false)) to keep their buffer.
        onRemove: (entry) => clearUserTerminalBuffer(entry.sessionId, entry.terminalId),
        onIdle: (entry) => {
            const terminalSocket = terminalNs.sockets.get(entry.socketId)
            terminalSocket?.emit('terminal:error', {
                terminalId: entry.terminalId,
                message: 'Terminal closed due to inactivity.'
            })
            const cliSocket = cliNs.sockets.get(entry.cliSocketId)
            cliSocket?.emit('terminal:close', {
                sessionId: entry.sessionId,
                terminalId: entry.terminalId
            })
        }
    })

    // Disconnect just the affected account, including attached terminal clients.
    const disconnect = (namespace: string, deviceId?: string) => {
        for (const group of [terminalNs, cliNs]) {
            for (const socket of group.sockets.values()) {
                if (socket.data.namespace === namespace && (!deviceId || socket.data.deviceId === deviceId)) {
                    socket.disconnect()
                }
            }
        }
    }
    deps.store.accounts.onRevoke(disconnect)
    deps.store.mfa?.onRevoke(disconnect)
    for (const ns of [cliNs, terminalNs]) {
        ns.on('connection', socket => {
            const id = socket.data.deviceId
            if (!id) return
            const disconnected = deps.store.mfa.trackConnection(id)
            socket.once('disconnect', disconnected)
            const stop = watchDeviceExpiry(deps.store.mfa, id, () => socket.disconnect())
            socket.once('disconnect', stop)
        })
    }

    cliNs.use((socket, next) => {
        const auth = socket.handshake.auth as Record<string, unknown> | undefined
        const token = typeof auth?.token === 'string' ? auth.token : null
        if (!token) return next(new Error('Invalid token'))
        const parsed = authenticateCli(token, configuration.cliApiToken, deps.store.accounts, deps.store.mfa)
        if ('error' in parsed) return next(new Error(parsed.error))
        const { namespace: ns, userId, authVersion, runner } = parsed
        if (auth?.sessionId !== undefined) {
            const session = typeof auth.sessionId === 'string' && deps.store.sessions.getSessionByNamespace(auth.sessionId, ns)
            if (!session || !matchesRunner(session.metadata, runner?.machineId)) return next(new Error('Access denied'))
        }
        if (auth?.machineId !== undefined && (typeof auth.machineId !== 'string'
            || (runner && auth.machineId !== runner.machineId) || !deps.store.machines.getMachineByNamespace(auth.machineId, ns))) {
            return next(new Error('Access denied'))
        }
        socket.data.namespace = ns
        socket.data.userId = userId
        socket.data.deviceId = runner?.deviceId
        socket.data.runnerMachineId = runner?.machineId
        if (userId !== undefined && authVersion !== undefined) {
            socket.use((_packet, done) => {
                if (deps.store.accounts.isCurrent(ns, userId, authVersion)) return done()
                socket.disconnect()
            })
        }
        next()
    })
    cliNs.on('connection', (socket) => registerCliHandlers(socket as CliSocketWithData, {
        io,
        store: deps.store,
        rpcRegistry,
        terminalRegistry,
        onSessionAlive: deps.onSessionAlive,
        onSessionReady: deps.onSessionReady,
        onSessionEnd: deps.onSessionEnd,
        onMachineAlive: deps.onMachineAlive,
        onSessionChildExited: deps.onSessionChildExited,
        onWebappEvent: deps.onWebappEvent,
        onBackgroundTasks: deps.onBackgroundTasks,
        onSessionActivity: deps.onSessionActivity,
        onAgentProgress: deps.onAgentProgress,
        onSweepImmediateQueued: deps.onSweepImmediateQueued,
        onMessagesConsumed: deps.onMessagesConsumed
    }))

    terminalNs.use(async (socket, next) => {
        const auth = socket.handshake.auth as Record<string, unknown> | undefined
        const token = typeof auth?.token === 'string' ? auth.token : null
        if (!token) {
            return next(new Error('Missing token'))
        }

        try {
            const claims = await verifyWebJwt(token, deps.jwtSecret, deps.store.accounts, deps.store.mfa)
            if (claims.runner) return next(new Error('Access denied'))
            socket.data.deviceId = claims.did
            socket.data.userId = claims.uid
            socket.data.namespace = claims.ns
            next()
            return
        } catch {
            return next(new Error('Invalid token'))
        }
    })
    terminalNs.on('connection', (socket) => registerTerminalHandlers(socket, {
        io,
        getSession: (sessionId) => {
            return deps.getSession?.(sessionId) ?? deps.store.sessions.getSession(sessionId)
        },
        terminalRegistry,
        maxTerminalsPerSocket,
        maxTerminalsPerSession
    }))

    return { io, engine, rpcRegistry }
}
