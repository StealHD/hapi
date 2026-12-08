import type { Socket } from 'socket.io'

export type RpcKind = 'machine' | 'session'

function scopedKey(namespace: string, kind: RpcKind, method: string): string {
    return JSON.stringify([namespace, kind, method])
}

export class RpcRegistry {
    private readonly methodToSocketId: Map<string, string> = new Map()
    private readonly socketIdToMethods: Map<string, Set<string>> = new Map()

    register(socket: Socket, name: string, kind: RpcKind = 'session'): void {
        const method = scopedKey(socket.data?.namespace ?? 'default', kind, name)
        if (!name) {
            return
        }

        this.methodToSocketId.set(method, socket.id)

        const existing = this.socketIdToMethods.get(socket.id)
        if (existing) {
            existing.add(method)
        } else {
            this.socketIdToMethods.set(socket.id, new Set([method]))
        }
    }

    unregister(socket: Socket, name: string, kind: RpcKind = 'session'): void {
        const method = scopedKey(socket.data?.namespace ?? 'default', kind, name)
        const socketId = this.methodToSocketId.get(method)
        if (socketId === socket.id) {
            this.methodToSocketId.delete(method)
        }

        const methods = this.socketIdToMethods.get(socket.id)
        if (methods) {
            methods.delete(method)
            if (methods.size === 0) {
                this.socketIdToMethods.delete(socket.id)
            }
        }
    }

    unregisterAll(socket: Socket): void {
        const methods = this.socketIdToMethods.get(socket.id)
        if (!methods) {
            return
        }
        for (const method of methods) {
            const socketId = this.methodToSocketId.get(method)
            if (socketId === socket.id) {
                this.methodToSocketId.delete(method)
            }
        }
        this.socketIdToMethods.delete(socket.id)
    }

    getSocketIdForMethod(method: string, namespace = 'default', kind: RpcKind = 'session'): string | null {
        return this.methodToSocketId.get(scopedKey(namespace, kind, method)) ?? null
    }
}

