import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDesktopWake } from './desktopWake'

const { execFile, realpath, stat } = vi.hoisted(() => ({
    execFile: vi.fn(), realpath: vi.fn(), stat: vi.fn()
}))
vi.mock('node:child_process', () => ({ execFile }))
vi.mock('node:fs/promises', () => ({ realpath, stat }))
vi.mock('node:os', () => ({ userInfo: () => ({ uid: 501, homedir: '/Users/test' }) }))

const thread = '019657a4-dad7-7000-8080-000000000001'
const home = '/Users/test/.codex'
const lock = `${home}/thread-writer-locks/${thread}.lock`
const app = '/Applications/ChatGPT.app'
const writer = `${app}/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`
const helper = `${app}/Contents/Frameworks/Codex Framework.framework/Versions/159.0.8154.59/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)`
const chat = `${app}/Contents/MacOS/ChatGPT`
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

function fixture() {
    const rows: Record<string, string> = { 42: `501 41 ${writer}`, 41: `501 1 ${chat}` }
    const metadata: Record<string, string> = { CFBundleShortVersionString: '26.1209.41427', CFBundleVersion: '40556' }
    const state = { pids: '42', openError: false }
    const opens: string[][] = []
    execFile.mockImplementation((file: string, args: string[], _options, callback) => {
        let output: string | undefined
        if (file === '/usr/bin/plutil' && args[0] === '-extract' && args[2] === 'raw' && args[3] === `${app}/Contents/Info.plist`) {
            output = metadata[args[1]]
        }
        if (file === '/usr/sbin/lsof' && args.includes('-t') && args.at(-1) === lock) output = state.pids
        if (file === '/bin/ps' && args.includes('uid=,ppid=,comm=')) output = rows[args[args.indexOf('-p') + 1]]
        if (file === '/usr/bin/open') {
            opens.push(args)
            if (!state.openError) output = ''
        }
        if (output === undefined) callback(new Error('command failed'))
        else callback(null, `  ${output}\n`, '')
    })
    return { ...createDesktopWake(thread, home), rows, metadata, state, opens }
}

describe('desktop thread wake', () => {
    beforeEach(() => {
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
        realpath.mockImplementation(async (path: string) => path)
        stat.mockResolvedValue({ isFile: () => true, uid: 501, nlink: 1 })
    })
    afterEach(() => {
        Object.defineProperty(process, 'platform', platform)
        vi.resetAllMocks()
    })

    it('only opens the fixed background URL on wake, never while checking', async () => {
        const { check, wake, opens } = fixture()
        expect(await check()).toBe(true)
        expect(opens).toEqual([])
        await wake()
        expect(opens).toEqual([['-g', '-a', app, `codex://threads/wake/${thread}`]])
    })

    it('recognizes the bundled helper and rechecks its parent before opening', async () => {
        const { check, wake, rows, opens } = fixture()
        rows[42] = `501 41 ${writer.replace('CodexCLI.app', 'bin/../CodexCLI.app')}`
        rows[41] = `501 40 ${helper}`
        rows[40] = `501 1 ${chat}`
        expect(await check()).toBe(true)
        rows[40] = '501 1 /usr/local/bin/hapi'
        await expect(wake()).rejects.toThrow('unavailable')
        expect(opens).toEqual([])
    })

    it('recognizes ChatGPT 41015 with its signed-bundle helper but never mixes version/build pairs', async () => {
        const { check, wake, rows, metadata, opens } = fixture()
        rows[41] = `501 40 ${helper}`
        rows[40] = `501 1 ${chat}`
        metadata.CFBundleVersion = '41015'
        expect(await check()).toBe(false)
        metadata.CFBundleShortVersionString = '26.1212.21740'
        expect(await check()).toBe(true)
        expect(opens).toHaveLength(0)
        await wake()
        expect(opens).toEqual([['-g', '-a', app, `codex://threads/wake/${thread}`]])
        metadata.CFBundleVersion = '40556'
        await expect(wake()).rejects.toThrow('unavailable')
        expect(opens).toHaveLength(1)
    })

    it('rejects non-default homes, malformed thread IDs and non-macOS without probing', async () => {
        const { check } = fixture()
        expect(await createDesktopWake(thread, '/tmp/.codex').check()).toBe(false)
        expect(await createDesktopWake(`${thread}?other`, home).check()).toBe(false)
        Object.defineProperty(process, 'platform', { value: 'linux' })
        expect(await check()).toBe(false)
        expect(realpath).not.toHaveBeenCalled()
        expect(execFile).not.toHaveBeenCalled()
    })

    it('rejects redirected app and lock paths, missing or shared locks', async () => {
        const { check } = fixture()
        realpath.mockResolvedValueOnce('/tmp/ChatGPT.app')
        expect(await check()).toBe(false)
        realpath.mockResolvedValueOnce(app).mockResolvedValueOnce('/other/thread.lock')
        expect(await check()).toBe(false)
        stat.mockRejectedValueOnce(new Error('missing'))
        expect(await check()).toBe(false)
        stat.mockResolvedValueOnce({ isFile: () => true, uid: 501, nlink: 2 })
        expect(await check()).toBe(false)
        expect(execFile).not.toHaveBeenCalled()
    })

    it.each(['CFBundleShortVersionString', 'CFBundleVersion'])('rechecks the exact %s', async key => {
        const { check, wake, metadata, opens } = fixture()
        expect(await check()).toBe(true)
        metadata[key] += '0'
        await expect(wake()).rejects.toThrow('unavailable')
        expect(opens).toEqual([])
    })

    it.each(['', '42\n43', '99', '-42'])('requires one live opener, got %j', async pids => {
        const { check, state } = fixture()
        state.pids = pids
        expect(await check()).toBe(false)
    })

    it.each([
        [42, `502 41 ${writer}`],
        [42, '501 41 /usr/local/bin/codex'],
        [41, `502 1 ${chat}`],
        [41, '501 1 /usr/local/bin/hapi'],
        [41, `501 1 ${chat}-copy`],
        [41, `501 1 ${helper}`]
    ] as const)('rejects other users and unrelated processes at PID %i (%s)', async (pid, row) => {
        const { rows, check } = fixture()
        rows[pid] = row
        expect(await check()).toBe(false)
    })

    it('propagates a failed dispatch without retrying', async () => {
        const { wake, opens, state } = fixture()
        state.openError = true
        await expect(wake()).rejects.toThrow('command failed')
        expect(opens).toHaveLength(1)
    })
})
