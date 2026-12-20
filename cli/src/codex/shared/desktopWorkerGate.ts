import { createHash } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import type { CodexDesktopRequest, DesktopHistoryProof, DesktopStartupRetry } from '@hapi/protocol/schemas'
import { logger } from '@/ui/logger'

type Request = Exclude<CodexDesktopRequest, { action: 'index' }>
type Verification = Extract<Request, { action: 'verify-history' }>
type Result = true | DesktopHistoryProof | DesktopStartupRetry
type Spawn = (cwd: string, deadline: number) => ChildProcess
const VERIFIED = 'HAPI_DESKTOP_VERIFIED'
export const READY = 'HAPI_DESKTOP_READY'
export const RETRY = 'HAPI_DESKTOP_RETRY'
export const RETRY_EXIT = 75
const WAIT_MS = 25_000
const STARTUP_MS = 55_000
const WINDOWS_EXIT_WAIT_MS = 2_000

export const desktopTrace = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 12)

function waitFor(child: ChildProcess, marker: string, deadline: number, attemptId?: string): Promise<true | DesktopStartupRetry> {
    return new Promise((resolve, reject) => {
        let output = ''
        let retry = false
        let exited = false
        const finish = (result: true | DesktopStartupRetry | Error) => {
            clearTimeout(timer)
            child.off('exit', exit)
            child.off('close', afterDrain)
            child.off('error', fail)
            child.stdout?.off('data', receive)
            if (result instanceof Error) reject(result)
            else resolve(result)
        }
        const receive = (chunk: Buffer) => {
            const lines = (output + chunk.toString()).split('\n')
            output = lines.pop()!.slice(-256)
            if (!exited && Date.now() < deadline && lines.includes(marker)) {
                logger.debug('[Codex desktop] worker signal', { pid: child.pid, marker, elapsedMs: STARTUP_MS + Date.now() - deadline })
                finish(true)
            } else if (lines.includes(RETRY)) {
                retry = true
            }
        }
        const earlyExit = () => finish(new Error('Cannot verify or open native Codex history. Check the desktop worker log.'))
        const afterDrain = () => {
            if (retry && attemptId && Date.now() < deadline) {
                finish({ ok: false, code: 'desktop_startup_transient', retryable: true, exited: true, attemptId })
            } else earlyExit()
        }
        const exit = (code: number | null, signal: NodeJS.Signals | null) => {
            exited = true
            if (!attemptId || code !== RETRY_EXIT || signal !== null) return earlyExit()
            // Node may deliver the final stdout chunk after exit but before close.
            if (retry || child.stdout?.readableEnded) afterDrain()
            else child.once('close', afterDrain)
        }
        const fail = () => finish(new Error('Desktop worker process error'))
        const timer = setTimeout(() => {
            logger.warn('[Codex desktop] startup timed out', { pid: child.pid, marker })
            finish(new Error('Desktop worker startup timed out'))
        }, Math.max(0, deadline - Date.now()))
        child.stdout?.on('data', receive)
        child.once('error', fail)
        child.once('exit', exit)
    })
}

/** Hold the verified snapshot inside a read-only worker until the Hub commits
 * its conditional metadata update. Only the nonce and deadline cross stdin. */
export class DesktopWorkerGate {
    private jobs = new Map<string, { key: string; task: Promise<Result> }>()
    private prepared = new Map<string, { request: Verification; child: ChildProcess; timer: NodeJS.Timeout }>()
    // A timed-out wait is not evidence of exit. Keep ownership until the child exits.
    private live = new Map<string, ChildProcess>()

    run(request: Request, authorize: () => Promise<string>, spawn: Spawn, platform?: 'windows') {
        const key = JSON.stringify(request)
        const existing = this.jobs.get(request.sessionId)
        if (existing) {
            if (existing.key !== key) throw new Error('Desktop request in progress')
            return existing.task
        }
        const task = this.start(request, authorize, spawn, platform)
            .finally(() => this.jobs.delete(request.sessionId))
        this.jobs.set(request.sessionId, { key, task })
        return task
    }

    private async start(request: Request, authorize: () => Promise<string>, spawn: Spawn, platform?: 'windows'): Promise<Result> {
        const { sessionId, threadId, home, attemptId, action } = request
        const started = Date.now()
        const deadline = started + STARTUP_MS
        const trace = desktopTrace(sessionId)
        logger.debug('[Codex desktop] request received', { trace, action, recovery: !!attemptId })
        const cwd = await authorize()
        if (Date.now() >= deadline) throw new Error('Desktop authorization timed out')
        logger.debug('[Codex desktop] authorized', { trace, action, elapsedMs: Date.now() - started })
        const saved = this.prepared.get(sessionId)
        if (request.action === 'open' && attemptId) {
            if (!saved || saved.request.attemptId !== attemptId || saved.request.home !== home ||
                saved.request.threadId !== threadId || !saved.child.stdin?.writable) throw new Error('Expired desktop verification')
            clearTimeout(saved.timer)
            this.prepared.delete(sessionId)
            const ready = waitFor(saved.child, READY, deadline, attemptId)
            saved.child.stdin.end(attemptId + ' ' + deadline + '\n')
            return ready
        }
        if (saved) throw new Error('Desktop verification in progress')
        // A Windows worker advertises inactive to the Hub just before process exit.
        // Let the Runner observe that exit before reopening the same project. Never
        // drop ownership on a timer or extend the original startup deadline.
        const previous = this.live.get(sessionId)
        if (previous && platform === 'windows' && action === 'open') {
            await new Promise<void>((resolve, reject) => {
                const exited = () => {
                    clearTimeout(timer)
                    resolve()
                }
                const timer = setTimeout(() => {
                    previous.off('exit', exited)
                    reject(new Error('Desktop worker still running'))
                }, Math.min(WINDOWS_EXIT_WAIT_MS, deadline - Date.now()))
                previous.once('exit', exited)
            })
            if (await authorize() !== cwd) throw new Error('Desktop binding changed during handoff')
            if (Date.now() >= deadline) throw new Error('Desktop authorization timed out')
        }
        if (this.live.has(sessionId)) throw new Error('Desktop worker still running')
        const child = spawn(cwd, deadline)
        this.live.set(sessionId, child)
        logger.debug('[Codex desktop] worker spawned', { trace, action, pid: child.pid, elapsedMs: Date.now() - started })
        const release = () => {
            if (this.live.get(sessionId) === child) this.live.delete(sessionId)
        }
        child.once('error', () => { if (!child.pid) release() })
        child.once('exit', (code, signal) => {
            release()
            logger.debug('[Codex desktop] worker exited', { trace, pid: child.pid, code, signal, elapsedMs: Date.now() - started })
        })
        if (request.action === 'open') return waitFor(child, READY, deadline)
        child.stdin?.on('error', () => { /* early exit is handled by waitFor */ })
        try {
            await waitFor(child, VERIFIED, deadline)
            if (!this.live.has(sessionId)) throw new Error('Expired desktop verification')
        } catch (error) {
            child.stdin?.end()
            throw error
        }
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

export async function awaitDesktopActivation(attemptId: string): Promise<number> {
    return new Promise<number>((resolve, reject) => {
        let input = ''
        const finish = (deadline?: number) => {
            clearTimeout(timer)
            process.stdin.off('data', data)
            process.stdin.off('end', closed)
            process.stdin.pause()
            if (deadline && deadline > Date.now() && deadline <= Date.now() + STARTUP_MS) resolve(deadline)
            else reject(new Error('Desktop verification was not committed'))
        }
        const closed = () => finish()
        const data = (chunk: Buffer) => {
            input += chunk.toString()
            if (input.includes('\n') || input.length > 64) {
                const deadline = Number(input.slice(attemptId.length + 1))
                finish(input === attemptId + ' ' + deadline + '\n' ? deadline : undefined)
            }
        }
        const timer = setTimeout(closed, WAIT_MS)
        process.stdin.once('end', closed)
        process.stdin.on('data', data)
        process.stdout.write(VERIFIED + '\n')
    })
}
