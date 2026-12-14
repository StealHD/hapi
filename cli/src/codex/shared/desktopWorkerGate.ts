import type { ChildProcess } from 'node:child_process'
import type { CodexDesktopRequest, DesktopHistoryProof } from '@hapi/protocol/schemas'

type Request = Exclude<CodexDesktopRequest, { action: 'index' }>
type Verification = Extract<Request, { action: 'verify-history' }>
const VERIFIED = 'HAPI_DESKTOP_VERIFIED'
const READY = 'HAPI_DESKTOP_READY'
const WAIT_MS = 25_000

function waitFor(child: ChildProcess, marker: string): Promise<void> {
    return new Promise((resolve, reject) => {
        let output = ''
        const finish = (error?: Error) => {
            clearTimeout(timer)
            child.off('exit', exit)
            child.off('error', fail)
            child.stdout?.off('data', receive)
            if (error) reject(error)
            else resolve()
        }
        const receive = (chunk: Buffer) => {
            output = (output + chunk.toString()).slice(-256)
            if (output.includes(marker + '\n')) finish()
        }
        const exit = () => finish(new Error('Cannot verify or open native Codex history. Check the desktop worker log.'))
        const fail = (e: Error) => finish(e)
        const timer = setTimeout(() => finish(new Error('Desktop worker startup timed out')), 55_000)
        child.stdout?.on('data', receive)
        child.once('error', fail)
        child.once('exit', exit)
    })
}

/** Keep the verified snapshot inside a short-lived, read-only worker until
 * the Hub commits its conditional metadata update. Only the nonce crosses IPC. */
export class DesktopWorkerGate {
    private jobs = new Map<string, { key: string; task: Promise<boolean | DesktopHistoryProof> }>()
    private prepared = new Map<string, { request: Verification; child: ChildProcess; timer: NodeJS.Timeout }>()

    run(request: Request, authorize: () => Promise<string>, spawn: (cwd: string) => ChildProcess) {
        const key = JSON.stringify(request)
        const existing = this.jobs.get(request.sessionId)
        if (existing) {
            if (existing.key !== key) throw new Error('Desktop request in progress')
            return existing.task
        }
        const task = this.start(request, authorize, spawn).finally(() => this.jobs.delete(request.sessionId))
        this.jobs.set(request.sessionId, { key, task })
        return task
    }

    private async start(request: Request, authorize: () => Promise<string>, spawn: (cwd: string) => ChildProcess): Promise<boolean | DesktopHistoryProof> {
        const { sessionId, threadId, home, attemptId } = request
        const cwd = await authorize()
        const saved = this.prepared.get(sessionId)
        if (request.action === 'open' && attemptId) {
            if (!saved || saved.request.attemptId !== attemptId || saved.request.home !== home ||
                saved.request.threadId !== threadId || !saved.child.stdin?.writable) throw new Error('Expired desktop verification')
            clearTimeout(saved.timer)
            this.prepared.delete(sessionId)
            const ready = waitFor(saved.child, READY)
            saved.child.stdin.end(attemptId + '\n')
            await ready
            return true
        }
        if (saved) throw new Error('Desktop verification in progress')
        const child = spawn(cwd)
        if (request.action === 'open') {
            await waitFor(child, READY)
            return true
        }
        child.stdin?.on('error', () => { /* early exit is handled by waitFor */ })
        try { await waitFor(child, VERIFIED) }
        catch (e) { child.stdin?.end(); throw e }
        const discard = () => {
            if (this.prepared.get(sessionId)?.child === child) {
                this.prepared.delete(sessionId)
                clearTimeout(timer)
                child.stdin?.end()
            }
        }
        const timer = setTimeout(discard, WAIT_MS)
        this.prepared.set(sessionId, { child, request, timer })
        child.once('exit', discard)
        return { verified: true, sessionId, threadId, home, attemptId: request.attemptId, metadataVersion: request.metadataVersion }
    }
}

export async function awaitDesktopActivation(attemptId: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
        let input = ''
        const finish = (ok: boolean) => {
            clearTimeout(timer)
            process.stdin.off('data', data)
            process.stdin.off('end', closed)
            process.stdin.pause()
            if (ok) resolve()
            else reject(new Error('Desktop verification was not committed'))
        }
        const closed = () => finish(false)
        const data = (chunk: Buffer) => {
            input += chunk.toString()
            if (input.includes('\n') || input.length > 64) finish(input === attemptId + '\n')
        }
        const timer = setTimeout(closed, WAIT_MS)
        process.stdin.once('end', closed)
        process.stdin.on('data', data)
        process.stdout.write(VERIFIED + '\n')
    })
}
