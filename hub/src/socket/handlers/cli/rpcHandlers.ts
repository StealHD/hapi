import { z } from 'zod'
import type { RpcRegistry } from '../../rpcRegistry'
import type { CliSocketWithData } from '../../socketTypes'

const rpcRegisterSchema = z.object({
    method: z.string().min(1)
})

const rpcUnregisterSchema = z.object({
    method: z.string().min(1)
})

export function registerRpcHandlers(socket: CliSocketWithData, rpcRegistry: RpcRegistry): void {
    socket.on('rpc-register', (data: unknown) => {
        const parsed = rpcRegisterSchema.safeParse(data)
        if (!parsed.success) {
            return
        }
        const method = parsed.data.method
        const auth = socket.handshake.auth
        // Preserve the existing id:method wire format, but only an authorized
        // connection for this exact target may advertise its handlers.
        for (const kind of ['machine', 'session'] as const) {
            const id = auth[kind + 'Id']
            if (typeof id === 'string' && method.startsWith(id + ':') && socket.rooms.has(kind + ':' + id)) {
                rpcRegistry.register(socket, method, kind)
                return
            }
        }
        socket.emit('error', { message: 'RPC target access denied', code: 'access-denied' })
    })

    socket.on('rpc-unregister', (data: unknown) => {
        const parsed = rpcUnregisterSchema.safeParse(data)
        if (!parsed.success) {
            return
        }
        rpcRegistry.unregister(socket, parsed.data.method, socket.handshake.auth.machineId ? 'machine' : 'session')
    })
}
