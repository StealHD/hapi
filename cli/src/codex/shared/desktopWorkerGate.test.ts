import type { ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@/ui/logger'
import { DesktopWorkerGate, READY, RETRY, RETRY_EXIT } from './desktopWorkerGate'

const open = { action: 'open', sessionId: randomUUID(), threadId: randomUUID(), home: 'f'.repeat(64) } as const
const recovery = { ...open, attemptId: randomUUID() }
const verify = { ...recovery, action: 'verify-history', metadataVersion: 3 } as const
const authorize = async () => '/private/workspace'

function worker() {
    const gate = new DesktopWorkerGate()
    const child = Object.assign(new EventEmitter(), { pid: 42, stdin: new PassThrough(), stdout: new PassThrough() })
    const spawn = vi.fn((_cwd: string, _deadline: number) => child as unknown as ChildProcess)
    const activate = async () => {
        const checking = gate.run(verify, authorize, spawn)
        await Promise.resolve()
        child.stdout.write('HAPI_DESKTOP_VERIFIED\n')
        await checking
        const opened = gate.run(recovery, authorize, spawn)
        await Promise.resolve()
        return { opened }
    }
    return { gate, child, spawn, activate }
}

afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
})

describe('desktop worker ownership and retry receipts', () => {

    async function running() {
        const previous = worker()
        const started = previous.gate.run(open, authorize, previous.spawn, 'windows')
        await Promise.resolve()
        previous.child.stdout.write(READY + '\n')
        await started
        return { ...previous, next: worker() }
    }

    it('joins Windows reopens and rechecks the project after the previous worker exits', async () => {
        const { gate, child, next } = await running()
        const check = vi.fn(authorize)
        const pending = gate.run(open, check, next.spawn, 'windows')
        expect(gate.run(open, check, next.spawn, 'windows')).toBe(pending)
        await vi.waitFor(() => expect(child.listenerCount('exit')).toBe(2))
        expect(next.spawn).not.toHaveBeenCalled()
        child.emit('exit', 0, null)
        await vi.waitFor(() => expect(next.spawn).toHaveBeenCalledOnce())
        expect(check).toHaveBeenCalledTimes(2)
        next.child.stdout.write(READY + '\n')
        await expect(pending).resolves.toBe(true)
    })

    it('keeps the Windows worker on a handoff timeout and removes only the waiter', async () => {
        vi.useFakeTimers()
        const { gate, child, next } = await running()
        const failed = expect(gate.run(open, authorize, next.spawn, 'windows')).rejects.toThrow('still running')
        await vi.advanceTimersByTimeAsync(2_000)
        await failed
        expect(child.listenerCount('exit')).toBe(1)
        await expect(gate.run(open, authorize, next.spawn)).rejects.toThrow('still running')
        expect(next.spawn).not.toHaveBeenCalled()
    })

    it.each(['revoked', 'changed', 'expired'])('rejects a %s Windows binding before spawning', async reason => {
        vi.useFakeTimers()
        const { gate, child, next } = await running()
        const check = vi.fn(authorize).mockImplementationOnce(authorize).mockImplementationOnce(async () => {
            if (reason === 'revoked') throw new Error('access revoked')
            if (reason === 'expired') vi.advanceTimersByTime(55_000)
            return reason === 'changed' ? '/other' : authorize()
        })
        const failed = expect(gate.run(open, check, next.spawn, 'windows')).rejects.toThrow(/revoked|changed|timed out/)
        await vi.advanceTimersByTimeAsync(1)
        child.emit('exit', 0, null)
        await failed
        expect(next.spawn).not.toHaveBeenCalled()
    })

    it('does not wait on a Mac open, history verification or expired recovery', async () => {
        const { gate, child, next } = await running()
        await expect(gate.run(open, authorize, next.spawn)).rejects.toThrow('still running')
        await expect(gate.run(verify, authorize, next.spawn, 'windows')).rejects.toThrow('still running')
        await expect(gate.run(recovery, authorize, next.spawn, 'windows')).rejects.toThrow('Expired')
        expect(child.listenerCount('exit')).toBe(1)
        expect(next.spawn).not.toHaveBeenCalled()
    })

    it('requires cleanup signal plus a matching process exit before authorizing one fresh open', async () => {
        const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {})
        const { gate, child, activate, spawn } = worker()
        const { opened } = await activate()
        child.stdout.write('HAPI_DESKTOP_RE')
        child.stdout.write('TRY\n')
        expect(() => gate.run(open, authorize, spawn)).toThrow('in progress')
        expect(spawn).toHaveBeenCalledOnce()
        child.emit('exit', RETRY_EXIT, null)
        await expect(opened).resolves.toEqual({ ok: false, code: 'desktop_startup_transient', retryable: true,
            exited: true, attemptId: recovery.attemptId })
        await expect(gate.run(recovery, authorize, spawn)).rejects.toThrow('Expired')
        const fresh = worker()
        const retry = gate.run(open, authorize, fresh.spawn)
        await Promise.resolve()
        fresh.child.stdout.write(READY + '\n')
        await expect(retry).resolves.toBe(true)
        const logs = JSON.stringify(debug.mock.calls)
        for (const value of [open.sessionId, open.threadId, open.home, recovery.attemptId, await authorize()]) {
            expect(logs).not.toContain(value)
        }
    })

    it.each([
        [RETRY_EXIT, null, false], [1, null, true], [null, 'SIGKILL', true], [RETRY_EXIT, 'SIGTERM', true]
    ])('rejects ambiguous exit code=%s signal=%s signaled=%s', async (code, signal, signaled) => {
        const { child, activate } = worker()
        const { opened } = await activate()
        if (signaled) child.stdout.write(RETRY + '\n')
        child.emit('exit', code, signal)
        child.emit('close', code, signal)
        await expect(opened).rejects.toThrow('Cannot verify')
    })

    it('accepts the final cleanup marker between exit and stream close', async () => {
        const { child, activate } = worker()
        const { opened } = await activate()
        child.emit('exit', RETRY_EXIT, null)
        child.stdout.write(RETRY + '\n')
        child.emit('close', RETRY_EXIT, null)
        await expect(opened).resolves.toMatchObject({ retryable: true, exited: true, attemptId: recovery.attemptId })
    })

    it('never upgrades an ordinary open into a recovery retry', async () => {
        const { gate, child, spawn } = worker()
        const result = gate.run(open, authorize, spawn)
        await Promise.resolve()
        child.stdout.write(RETRY + '\n')
        child.emit('exit', RETRY_EXIT, null)
        await expect(result).rejects.toThrow('Cannot verify')
    })

    it('retains the live child through RPC timeout and late readiness until actual exit', async () => {
        vi.useFakeTimers()
        const { gate, child, spawn, activate } = worker()
        const { opened } = await activate()
        const failure = expect(opened).rejects.toThrow('timed out')
        await vi.advanceTimersByTimeAsync(55_000)
        await failure
        child.stdout.write(READY + '\n')
        await expect(gate.run(open, authorize, spawn)).rejects.toThrow('still running')
        expect(spawn).toHaveBeenCalledOnce()
        child.emit('exit', 1, null)
        const fresh = worker()
        const retry = gate.run(open, authorize, fresh.spawn)
        await Promise.resolve()
        fresh.child.stdout.write(READY + '\n')
        await expect(retry).resolves.toBe(true)
    })

    it('counts authorization against the startup deadline and never spawns after expiry', async () => {
        vi.useFakeTimers()
        const { gate, spawn } = worker()
        const result = gate.run(open, async () => {
            vi.advanceTimersByTime(55_000)
            return authorize()
        }, spawn)
        await expect(result).rejects.toThrow('timed out')
        expect(spawn).not.toHaveBeenCalled()
    })
})
