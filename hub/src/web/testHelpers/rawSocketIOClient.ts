/**
 * Raw WebSocket wrapper matching the exact Engine.IO v4 + Socket.IO v4 text
 * framing implemented by iOS `TerminalSocketCodec` (direct WebSocket upgrade
 * without HTTP long-polling).
 */
export class RawSocketIOClient {
    readonly ws: WebSocket
    private readonly queue: string[] = []
    private readonly waiters: Array<{
        predicate: (frame: string) => boolean
        resolve: (frame: string) => void
        reject: (err: Error) => void
        timer: ReturnType<typeof setTimeout>
    }> = []

    constructor(url: string) {
        this.ws = new WebSocket(url)
        this.ws.addEventListener('message', (event) => {
            const text = typeof event.data === 'string' ? event.data : String(event.data)
            // Automatically answer Engine.IO ping ('2') with pong ('3') just like TerminalSocketClient.
            if (text === '2') {
                this.ws.send('3')
                return
            }
            const idx = this.waiters.findIndex((w) => w.predicate(text))
            if (idx >= 0) {
                const [waiter] = this.waiters.splice(idx, 1)
                clearTimeout(waiter.timer)
                waiter.resolve(text)
            } else {
                this.queue.push(text)
            }
        })
    }

    async waitForOpen(): Promise<void> {
        if (this.ws.readyState === WebSocket.OPEN) return
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('WebSocket open timeout')), 5_000)
            this.ws.addEventListener('open', () => {
                clearTimeout(timer)
                resolve()
            }, { once: true })
            this.ws.addEventListener('error', () => {
                clearTimeout(timer)
                reject(new Error('WebSocket open error'))
            }, { once: true })
        })
    }

    waitForFrame(predicate: (frame: string) => boolean, timeoutMs = 5_000): Promise<string> {
        const queuedIdx = this.queue.findIndex(predicate)
        if (queuedIdx >= 0) {
            const [frame] = this.queue.splice(queuedIdx, 1)
            return Promise.resolve(frame)
        }
        return new Promise<string>((resolve, reject) => {
            const timer = setTimeout(() => {
                const idx = this.waiters.findIndex((w) => w.resolve === resolve)
                if (idx >= 0) this.waiters.splice(idx, 1)
                reject(new Error(`Timed out waiting for matching frame (queued: ${JSON.stringify(this.queue)})`))
            }, timeoutMs)
            this.waiters.push({ predicate, resolve, reject, timer })
        })
    }

    send(frame: string): void {
        this.ws.send(frame)
    }

    close(): void {
        try {
            this.ws.close()
        } catch {
            // ignore
        }
    }
}
