import { createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiSessionClient } from '@/api/apiSession'
import { logger } from '@/ui/logger'
import { AttachedHistoryChangedError } from './attachedHistory'
import { runDesktopWorker } from './desktopCooperation'
import { READY, RETRY, RETRY_EXIT } from './desktopWorkerGate'

const fake = vi.hoisted(() => ({
    getSession: vi.fn(), initialize: vi.fn(), verify: vi.fn(), commit: vi.fn(), bootstrap: vi.fn(),
    prepare: vi.fn(), bind: vi.fn(), activate: vi.fn(), close: vi.fn(), connected: vi.fn(),
    flush: vi.fn<ApiSessionClient['flush']>(), clean: true
}))
vi.mock('@/api/api', () => ({
    ApiClient: { create: async () => ({ getSession: fake.getSession, desktopReplayIds: async () => [] }) }
}))
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }))
vi.mock('@/ui/tokenInit', () => ({ initializeToken: fake.initialize }))
vi.mock('@/persistence', () => ({ readSettings: async () => ({ machineId: 'm' }) }))
vi.mock('@/agent/sessionFactory', () => ({ bootstrapExistingSession: fake.bootstrap }))
vi.mock('./desktopAdapter', () => ({ desktopEndpoint: async () => undefined }))
vi.mock('./desktopConfig', () => ({ desktopEnabled: () => true, desktopBinary: 'unused' }))
vi.mock('./registry', () => ({ codexHome: () => '/private/codex', runtimeDirectory: () => '/private/runtime' }))
vi.mock('./desktopWake', () => ({ createDesktopWake: () => undefined }))
vi.mock('./attached', () => ({}))
vi.mock('./launch', () => ({ initializeSharedClient: async () => {} }))
vi.mock('../codexAppServerClient', () => ({ CodexAppServerClient: class { async disconnect() {} } }))
vi.mock('./desktopHistory', () => ({ readNativeHistory: async () => thread, verifyDesktopTree: fake.verify }))
vi.mock('./desktopWorkerGate', async importOriginal => ({
    ...await importOriginal<typeof import('./desktopWorkerGate')>(), awaitDesktopActivation: fake.commit
}))
vi.mock('./root', () => ({
    SharedCodexRoot: class {
        desktopMode = 'background'
        canReleaseDesktop = async () => true
        prepare = fake.prepare
        bind = fake.bind
        activate = fake.activate
        close = fake.close
        client = { request: async () => ({ thread }) }
        session = { flush: fake.flush, isConnected: fake.connected, get closedWithoutInputAfterFlush() { return fake.clean } }
    }
}))

const thread = { id: randomUUID(), source: 'cli', threadSource: 'user', cwd: process.cwd(), createdAt: 1, updatedAt: 2 }
const home = createHash('sha256').update('/private/codex').digest('hex')
const open = { action: 'open', sessionId: randomUUID(), threadId: thread.id, home }
const verify = { ...open, action: 'verify-history', metadataVersion: 1, attemptId: randomUUID() }
const metadata = { flavor: 'codex', machineId: 'm', codexSessionId: thread.id, path: thread.cwd, codexDesktop: { home } }
const row = { id: open.sessionId, metadata, metadataVersion: 2 }
let clock = 0
const run = (recovery = true, remaining = 55_000) => {
    if (recovery) fake.getSession.mockResolvedValueOnce({
        ...row, metadata: { ...metadata, conversationHistoryDiverged: true }, metadataVersion: 1
    })
    return runDesktopWorker(JSON.stringify(recovery ? verify : open), clock + remaining, clock)
}
const timeout: ApiSessionClient['flush'] = async options => {
    clock += options!.timeoutMs!
    options!.onFailure!('agent-state')
    return false
}

beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('HAPI_INVOKED_CWD', thread.cwd)
    clock = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => clock)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    fake.getSession.mockResolvedValue(row)
    fake.commit.mockImplementation(async () => clock + 55_000)
    fake.verify.mockResolvedValue(new Map())
    fake.connected.mockReturnValue(true)
    fake.clean = true
    fake.flush.mockImplementation(timeout)
})
afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
})

describe('desktop worker startup', () => {
    it.each([true, false])('drains once more without re-initializing or re-activating (recovery=%s)', async recovery => {
        fake.flush.mockImplementationOnce(timeout).mockResolvedValueOnce(true)
        await expect(run(recovery, 8_000)).resolves.toBe(0)
        expect(fake.flush.mock.calls.map(([options]) => options!.timeoutMs)).toEqual([5_000, recovery ? 15_000 : 3_000])
        for (const method of [fake.initialize, fake.bootstrap, fake.prepare, fake.bind, fake.activate, fake.close]) {
            expect(method).toHaveBeenCalledOnce()
        }
        expect(fake.verify).toHaveBeenCalledTimes(recovery ? 1 : 0)
        expect(process.stdout.write).toHaveBeenCalledExactlyOnceWith(READY + '\n')
        expect(logger.debug).toHaveBeenCalledWith('[Codex desktop] readiness flush', expect.objectContaining({ stage: 'agent-state' }))
    })

    it('signals a recovery-only retry after two timeouts and successful cleanup', async () => {
        fake.close.mockImplementationOnce(async () => expect(process.stdout.write).not.toHaveBeenCalled())
        await expect(run()).resolves.toBe(RETRY_EXIT)
        expect(fake.flush).toHaveBeenCalledTimes(2)
        expect(fake.close).toHaveBeenCalledExactlyOnceWith(false)
        expect(process.stdout.write).toHaveBeenCalledExactlyOnceWith(RETRY + '\n')
    })

    it.each(['ordinary', 'disconnected', 'expired', 'dirty', 'cleanup failed', 'early failure', 'history changed', 'binding changed'])(
        'does not certify an ambiguous or ineligible failure (%s)', async reason => {
            if (reason === 'disconnected') fake.connected.mockReturnValue(false)
            if (reason === 'expired') fake.commit.mockImplementation(async () => clock + 5_000)
            if (reason === 'dirty') fake.clean = false
            if (reason === 'early failure') fake.flush.mockResolvedValueOnce(false)
            if (reason === 'cleanup failed') fake.close.mockRejectedValueOnce(new Error('secret credential'))
            if (reason === 'history changed') fake.verify.mockRejectedValueOnce(new AttachedHistoryChangedError())
            if (reason === 'binding changed') fake.getSession.mockResolvedValue({ ...row, metadataVersion: 3 })
            await expect(run(reason !== 'ordinary')).resolves.toBe(1)
            expect(process.stdout.write).not.toHaveBeenCalled()
            if (['history changed', 'binding changed'].includes(reason)) expect(fake.bootstrap).not.toHaveBeenCalled()
            if (['expired', 'disconnected', 'early failure'].includes(reason)) expect(fake.flush).toHaveBeenCalledOnce()
            const logs = JSON.stringify([vi.mocked(logger.debug).mock.calls, vi.mocked(logger.warn).mock.calls])
            for (const secret of ['secret credential', thread.cwd, home, verify.attemptId, thread.id, row.id]) {
                expect(logs).not.toContain(secret)
            }
        })
})
