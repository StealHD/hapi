import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { validateAttachedHistory } from './attachedHistory'
import { checkpointPath, readNativeHistory, verifyDesktopTree } from './desktopHistory'
import { DesktopWorkerGate } from './desktopWorkerGate'
import { SharedCodexProjection } from './projection'
import type { ApiSessionClient } from '@/api/apiSession'

const dirs: string[] = []
afterEach(async () => {
    vi.useRealTimers()
    await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})
const item = { type: 'agentMessage', id: 'item', text: 'result' }
const turn = { id: 'turn', status: 'completed', items: [item] }
const late = { type: 'subAgentActivity', id: 'late', agentThreadId: 'child' }
const original = { id: 'root', turns: [turn] }
const extended = { id: 'root', turns: [{ ...turn, items: [item, late] }, { ...turn, id: 'next' }] }
const options = { desktopReader: true } as const

describe('verify one desktop history without activating a thread', () => {
    it.each(['safe', 'rewritten', 'missing', 'unrelated'] as const)('checks the root and all recorded children (%s)', async kind => {
        const dir = await mkdtemp(join(tmpdir(), 'desktop-check-'))
        dirs.push(dir)
        const rootFile = checkpointPath(dir, 'session', 'root')
        const childFile = checkpointPath(dir, 'session', 'child')
        await validateAttachedHistory(rootFile, original, options)
        await validateAttachedHistory(childFile, { id: 'child', turns: [turn] }, options)
        const before = await readFile(rootFile)
        const child = { id: 'child', parentThreadId: kind === 'unrelated' ? 'another' : 'root',
            turns: kind === 'rewritten' ? [{ ...turn, items: [] }] : [turn] }
        const client = { request: vi.fn(async (method: string) => {
            if (method === 'thread/list') return { data: kind === 'missing' ? [] : [child] }
            if (method === 'thread/read') return { thread: child }
            throw new Error('Unexpected operation: ' + method)
        }) }
        await expect(verifyDesktopTree(client, dir, 'session', 'root', original)).rejects.toThrow('No provable')
        const check = verifyDesktopTree(client, dir, 'session', 'root', extended)
        if (kind === 'safe') expect([...(await check).keys()]).toEqual(['root', 'child'])
        else await expect(check).rejects.toThrow()
        expect(await readFile(rootFile)).toEqual(before)
        expect(client.request.mock.calls.every(([m]) => m === 'thread/list' || m === 'thread/read')).toBe(true)
    })

    it('rejects repeated cursors instead of looping through a large history', async () => {
        const request = vi.fn(async () => ({ data: [turn], nextCursor: 'same' }))
        await expect(readNativeHistory({ request }, 'id', false, { historyMode: 'paginated' })).rejects.toThrow('cursor')
        expect(request).toHaveBeenCalledTimes(2)
    })

    it('avoids confirmed retransmission and skips unchanged conversions while preserving pending questions', async () => {
        const observed = vi.fn()
        const send = vi.fn()
        const session = { getMetadata: () => ({}), sendAgentMessage: send } as unknown as ApiSessionClient
        const question = { ...item, delivery: 'async', questions: [{ title: 'Color?', options: ['Red', 'Blue'] }] }
        const input = { id: 'root', turns: [{ ...turn, items: [question] }] }
        const first = new SharedCodexProjection(session, 'root', async () => {})
        await first.history(input)
        const id = send.mock.calls[0][1]
        send.mockClear()
        const next = new SharedCodexProjection(session, 'root', async () => {}, undefined, undefined, observed, new Set([id]))
        await next.history(input, true, ['hash'])
        await next.history(input, true, ['hash'])
        expect(observed).toHaveBeenCalledOnce()
        expect(send).not.toHaveBeenCalled()
        next.resetAfterHubReconnect()
        await next.history(input, true, ['hash'])
        expect(observed).toHaveBeenCalledTimes(2)
        await next.history({ turns: [input.turns[0], { ...turn, id: 'new', items: [{ ...question, id: 'new-item' }] }] }, true, ['hash', 'next-hash'])
        expect(send).toHaveBeenCalledOnce()
    })
})

describe('desktop verification handshake', () => {
    const verify = { action: 'verify-history', sessionId: 's', threadId: 't', home: 'h', attemptId: 'a', metadataVersion: 3 } as const
    const open = { action: 'open', sessionId: 's', threadId: 't', home: 'h', attemptId: 'a' } as const
    const authorize = async () => '/work'
    const makeChild = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() })

    it('requires the same attempt and re-authorization to reuse a single paused worker', async () => {
        const child = makeChild()
        const spawn = vi.fn(() => child as unknown as ChildProcess)
        const gate = new DesktopWorkerGate()
        const checking = gate.run(verify, authorize, spawn)
        expect(gate.run(verify, authorize, spawn)).toBe(checking)
        await Promise.resolve()
        child.stdout.write('HAPI_DESKTOP_')
        child.stdout.write('VERIFIED\n')
        await expect(checking).resolves.toEqual({ verified: true, sessionId: 's', threadId: 't', home: 'h', metadataVersion: 3, attemptId: 'a' })
        await expect(gate.run({ ...open, attemptId: 'other' }, authorize, spawn)).rejects.toThrow('Expired')
        await expect(gate.run(open, async () => { throw Error('changed') }, spawn)).rejects.toThrow('changed')
        expect(child.stdin.read()).toBeNull()
        const opening = gate.run(open, authorize, spawn)
        await Promise.resolve()
        expect(child.stdin.read().toString()).toMatch(/^a \d+\n$/)
        child.stdout.write('HAPI_DESKTOP_READY\n')
        await expect(opening).resolves.toBe(true)
        expect(spawn).toHaveBeenCalledOnce()
        await expect(gate.run(open, authorize, spawn)).rejects.toThrow('Expired')
    })
    it('never interprets an ordinary open or a terminated worker as a verification proof', async () => {
        const child = makeChild()
        const gate = new DesktopWorkerGate()
        const spawn = () => child as unknown as ChildProcess
        const result = gate.run(verify, authorize, spawn)
        expect(() => gate.run(open, authorize, spawn)).toThrow('in progress')
        await Promise.resolve()
        child.emit('exit', 1)
        await expect(result).rejects.toThrow('Cannot verify')
        await expect(gate.run(open, authorize, spawn)).rejects.toThrow('Expired')
    })
})
