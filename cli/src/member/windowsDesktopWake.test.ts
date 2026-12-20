import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createWindowsDesktopWake } from './windowsDesktopWake'

const { execFile, lstat, realpath } = vi.hoisted(() => ({
    execFile: vi.fn(), lstat: vi.fn(), realpath: vi.fn()
}))
vi.mock('node:child_process', () => ({ execFile, spawn: vi.fn() }))
vi.mock('node:fs/promises', () => ({ lstat, realpath }))

const thread = '019657a4-dad7-7000-8080-000000000001'
const home = 'C:\\项目\\.codex'
const app = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1215.5372.0_x64__2p2nqsd0c76g0\\app'
const binary = app + '\\resources\\codex.exe'
const lock = home + '\\thread-writer-locks\\' + thread + '.lock'
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('Windows native desktop wake', () => {
    beforeEach(() => {
        Object.defineProperty(process, 'platform', { value: 'win32' })
        vi.stubEnv('HAPI_HOME', 'test-private')
        vi.stubEnv('CLI_API_TOKEN', 'test-token')
        lstat.mockResolvedValue({ isFile: () => true, isSymbolicLink: () => false, nlink: 1 })
        realpath.mockResolvedValue(lock)
        execFile.mockImplementation((_file, _args, _options, callback) => callback(null, { stdout: 'woken\r\n' }))
    })
    afterEach(() => {
        Object.defineProperty(process, 'platform', platform)
        vi.unstubAllEnvs()
        vi.resetAllMocks()
    })

    it('targets the verified Store package, with a thread-only URL and no login parameters', async () => {
        const wake = createWindowsDesktopWake(thread, { home, binary })
        expect(await wake.check()).toBe(true)
        expect(execFile).not.toHaveBeenCalled()
        await wake.wake()
        expect(execFile).toHaveBeenCalledOnce()
        const [file, args, options] = execFile.mock.calls[0]
        expect(file).toMatch(/System32.*powershell\.exe$/i)
        expect(args).toContain('-NoProfile')
        expect(args.at(-1)).toContain('--single-argument codex://threads/wake/')
        expect(args.at(-1)).not.toContain(thread)
        expect(args.at(-1)).not.toMatch(/RmShutdown|RmRestart|Stop-Process|taskkill/i)
        expect(options.env).toMatchObject({
            HAPI_WAKE_COMMAND: app + '\\ChatGPT.exe', HAPI_WAKE_THREAD: thread,
            HAPI_WAKE_LOCK: lock, HAPI_WAKE_CLI: binary
        })
        expect(options.env.HAPI_HOME).toBeUndefined()
        expect(options.env.CLI_API_TOKEN).toBeUndefined()
    })

    it.each(['other platform', 'forged ID', 'different file', 'link', 'missing', 'other CLI'])(
        'never invokes the desktop on %s', async reason => {
            if (reason === 'other platform') Object.defineProperty(process, 'platform', { value: 'darwin' })
            if (reason === 'different file') realpath.mockResolvedValue(lock + '.other')
            if (reason === 'missing') lstat.mockRejectedValue(new Error('missing'))
            if (reason === 'link') lstat.mockResolvedValue({ isFile: () => true, isSymbolicLink: () => true, nlink: 1 })
            const wake = createWindowsDesktopWake(reason === 'forged ID' ? thread + '?prompt=hi' : thread, {
                home, binary: reason === 'other CLI' ? 'D:\\Other\\codex.exe' : binary
            })
            await expect(wake.wake()).rejects.toThrow()
            expect(execFile).not.toHaveBeenCalled()
        })

    it('rechecks after readiness and requires a positive response', async () => {
        const wake = createWindowsDesktopWake(thread, { home, binary })
        expect(await wake.check()).toBe(true)
        lstat.mockRejectedValueOnce(new Error('owner exited'))
        await expect(wake.wake()).rejects.toThrow()
        expect(execFile).not.toHaveBeenCalled()
        execFile.mockImplementationOnce((_file, _args, _options, callback) => callback(null, { stdout: 'unknown' }))
        await expect(wake.wake()).rejects.toThrow()
    })
})
