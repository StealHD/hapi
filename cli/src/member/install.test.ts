import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clientPaths, hubOrigin, install, installWindowsPackage, update, updateMode } from './install'
import { clientTarget, latestClient, newer } from './release'
import { pauseRunner, restartArgs, resumeRunner } from './runner'
import { verifyMacWorkspaces } from '@/runtime/macWorkspace'

vi.mock('@/runtime/macWorkspace', async (original) => ({
    ...await original<typeof import('@/runtime/macWorkspace')>(),
    verifyMacWorkspaces: vi.fn()
}))

vi.mock('./runner', async (original) => ({
    ...await original<typeof import('./runner')>(),
    pauseRunner: vi.fn(),
    resumeRunner: vi.fn()
}))

const oldTag = 'client-v1.0.9'
const nextTag = 'client-v1.0.10'
const hub = 'https://example.invalid:3445'

describe('member channel', () => {
    it('stages on macOS, requires an explicit tag and leaves other update commands unchanged', () => {
        expect(updateMode([], 'darwin')).toBe('stage')
        expect(updateMode(['--check'], 'darwin')).toBe('check')
        expect(updateMode(['--activate', nextTag], 'darwin')).toEqual({ activate: nextTag })
        expect(updateMode(['--activate', nextTag, '--workspace-root', tmpdir()], 'darwin'))
            .toEqual({ activate: nextTag, roots: [tmpdir()] })
        for (const args of [['--activate', nextTag, '--other'], ['--activate'], ['--activate', '../x'], ['--force']]) {
            expect(() => updateMode(args, 'darwin')).toThrow()
        }
        for (const platform of ['win32', 'linux'] as const) {
            expect(updateMode([], platform)).toBe('install')
            expect(() => updateMode(['--activate', nextTag], platform)).toThrow()
        }
    })

    it('compares stable versions numerically and refuses non-client tags', () => {
        expect(newer(nextTag, oldTag)).toBe(true)
        expect(newer(oldTag, nextTag)).toBe(false)
        expect(newer(oldTag, oldTag)).toBe(false)
        for (const input of ['custom-v1.2.3', 'client-v1.0.1-rc1', 'client-v01.0.0', '../../foo']) {
            expect(() => newer(input, oldTag)).toThrow()
        }
    })

    it('only accepts supported targets and HTTPS origins without a secret', () => {
        expect(clientTarget('win32-x64').asset).toBe('HAPI-Windows-x64.zip')
        expect(clientTarget('darwin-arm64').asset).toBe('HAPI-Mac-Apple-Silicon.zip')
        expect(clientTarget('linux-x64').asset).toBe('HAPI-Linux-x86_64.zip')
        expect(() => clientTarget('linux-arm64')).toThrow()
        expect(hubOrigin(hub + '/')).toBe(hub)
        for (const url of ['http://hub', 'https://a:b@hub', 'https://hub/key', 'https://hub/?token=x', 'https://hub/#x']) {
            expect(() => hubOrigin(url)).toThrow()
        }
    })

    it('replays only explicit existing workspace roots', () => {
        const start = ['runner', 'start-sync']
        const args = [...start, '--workspace-root', tmpdir(), '--workspace-root', process.cwd()]
        expect(restartArgs(args)).toEqual(args)
        expect(restartArgs(args, 'win32')).toEqual(args)
        expect(restartArgs(start, 'win32')).toEqual(start)
        expect(() => restartArgs([...start, '--workspace-root'], 'win32')).toThrow()
        for (const argv of [start, ['hub', 'start'], [...start, '--foo', tmpdir()], [...start, '--workspace-root', '.']]) {
            expect(() => restartArgs(argv, 'darwin')).toThrow()
        }
    })
})

describe.skipIf(!['darwin-arm64', 'linux-x64'].includes(`${process.platform}-${process.arch}`))('managed user installation', () => {
    let user: string
    let paths: ReturnType<typeof clientPaths>
    let archive: Buffer
    let digest: string
    const args = { argv: ['runner', 'start-sync', '--workspace-root', tmpdir()], codexBin: '/opt/codex' }

    function fakeRelease(overrides: Record<string, unknown> = {}, hash = digest) {
        const asset = { name: clientTarget().asset, state: 'uploaded', size: archive.length, digest: hash }
        const fetch = vi.fn(async (url: string) => {
            if (url === 'https://api.github.com/repos/StealHD/hapi/releases/latest') {
                return Response.json({ tag_name: nextTag, draft: false, prerelease: false, assets: [asset], ...overrides })
            }
            expect(url).toBe(`https://github.com/StealHD/hapi/releases/download/${nextTag}/${asset.name}`)
            const result = new Response(new Uint8Array(archive))
            Object.defineProperty(result, 'url', { value: url })
            return result
        })
        vi.stubGlobal('fetch', fetch)
        return fetch
    }

    function binary(tag: string) {
        const path = join(user, 'hapi')
        writeFileSync(path, `#!/bin/sh\necho hapi-senmora ${tag} ${'a'.repeat(40)}\n`, { mode: 0o700 })
        return path
    }

    beforeEach(async () => {
        vi.resetAllMocks()
        user = mkdtempSync(join(tmpdir(), 'hapi user '))
        paths = clientPaths(user)
        await install(paths, oldTag, hub, binary(oldTag))
        writeFileSync(join(paths.home, 'settings.json'), '{"machineId":"test","cliApiToken":"canary"}')
        binary(nextTag)
        execFileSync('zip', ['-q', 'test.zip', 'hapi'], { cwd: user })
        archive = readFileSync(join(user, 'test.zip'))
        digest = 'sha256:' + createHash('sha256').update(archive).digest('hex')
    })

    afterEach(() => {
        vi.unstubAllGlobals()
        rmSync(user, { recursive: true, force: true })
    })

    function active() {
        return execFileSync(paths.launcher, ['--version'], { env: { HOME: user }, encoding: 'utf8' }).split(' ')[1]
    }

    it('checks the final binary before publishing and can retry a failed installation', async () => {
        const fresh = clientPaths(join(user, 'fresh'))
        const project = join(user, 'project')
        const executable = join(fresh.root, nextTag, fresh.binary)
        vi.mocked(verifyMacWorkspaces).mockImplementationOnce(async (path, roots) => {
            expect(path).toBe(executable)
            expect(roots).toEqual([project])
            expect(existsSync(path)).toBe(true)
            expect(existsSync(fresh.launcher)).toBe(false)
            throw new Error('permission denied')
        })
        await expect(install(fresh, nextTag, hub, binary(nextTag), [project])).rejects.toThrow('permission denied')
        for (const file of [fresh.origin, fresh.current, fresh.launcher, executable]) expect(existsSync(file)).toBe(false)
        await install(fresh, nextTag, hub, binary(nextTag), [project])
        await install(fresh, nextTag, hub, binary(nextTag), [project])
        expect(verifyMacWorkspaces).toHaveBeenCalledTimes(3)
        expect(existsSync(fresh.launcher)).toBe(true)
    })

    it('does not preflight on download or stop the old client on a refused activation', async () => {
        fakeRelease()
        await update(paths, oldTag, 'stage')
        expect(verifyMacWorkspaces).not.toHaveBeenCalled()
        vi.mocked(pauseRunner).mockImplementationOnce(async (_home, _tag, _hub, check) => {
            await check!([tmpdir()])
            throw new Error('must not stop')
        })
        vi.mocked(verifyMacWorkspaces).mockRejectedValueOnce(new Error('folder denied'))
        await expect(update(paths, oldTag, { activate: nextTag, roots: [user] })).rejects.toThrow('folder denied')
        expect(verifyMacWorkspaces).toHaveBeenCalledWith(join(paths.root, nextTag, paths.binary), [tmpdir(), user])
        expect(resumeRunner).not.toHaveBeenCalled()
        expect(active()).toBe(oldTag)
        expect(existsSync(paths.pending)).toBe(true)
        expect(existsSync(join(paths.root, nextTag))).toBe(false)
    })

    it('checks a Windows-only release and migrates a previous install without touching global latest', async () => {
        const personal = join(paths.home, 'project-sync.json')
        writeFileSync(personal, JSON.stringify({ account: 'fixture', directory: 'C:/work' }))
        const payload = { tag_name: 'windows-' + nextTag, draft: false, prerelease: false, assets: [
            { name: 'HAPI-Windows-x64.zip', state: 'uploaded', size: archive.length, digest }
        ] }
        const api = vi.fn(async () => Response.json(payload))
        vi.stubGlobal('fetch', api)
        const zip = join(user, 'test.zip')
        await expect(installWindowsPackage(paths, nextTag, zip)).rejects.toThrow('Windows')
        expect(api).not.toHaveBeenCalled()
        const windows = { ...paths, windows: true }
        await installWindowsPackage(windows, nextTag, zip)
        expect(api).toHaveBeenCalledTimes(1)
        expect(api).toHaveBeenCalledWith('https://api.github.com/repos/StealHD/hapi/releases/tags/windows-' + nextTag, expect.anything())
        expect(active()).toBe(nextTag)
        expect(JSON.parse(readFileSync(personal, 'utf8'))).toEqual({ account: 'fixture', directory: 'C:/work' })
        expect(readFileSync(join(paths.home, 'settings.json'), 'utf8')).toBe('{"machineId":"test","cliApiToken":"canary"}')
        expect(verifyMacWorkspaces).not.toHaveBeenCalled()
        expect(resumeRunner).not.toHaveBeenCalled()
        expect(readFileSync(zip)).toEqual(archive)
    })

    it('rejects mismatched Windows tags, previews, drafts and tampered bytes before pausing', async () => {
        const windows = { ...paths, windows: true }
        const zip = join(user, 'test.zip')
        for (const overrides of [{ tag_name: nextTag }, { tag_name: 'windows-' + oldTag }, { prerelease: true }, { draft: true }]) {
            vi.stubGlobal('fetch', async () => Response.json({
                tag_name: 'windows-' + nextTag, draft: false, prerelease: false, assets: [
                    { name: 'HAPI-Windows-x64.zip', state: 'uploaded', size: archive.length, digest }
                ], ...overrides
            }))
            await expect(installWindowsPackage(windows, nextTag, zip)).rejects.toThrow()
        }
        vi.stubGlobal('fetch', async () => Response.json({
            tag_name: 'windows-' + nextTag, draft: false, prerelease: false, assets: [
                { name: 'HAPI-Windows-x64.zip', state: 'uploaded', size: archive.length, digest }
            ]
        }))
        writeFileSync(zip, Buffer.alloc(archive.length))
        await expect(installWindowsPackage(windows, nextTag, zip)).rejects.toThrow('SHA-256')
        expect(pauseRunner).not.toHaveBeenCalled()
        expect(active()).toBe(oldTag)
    })

    it('checks without downloading and never downgrades', async () => {
        const check = fakeRelease()
        await update(paths, oldTag, 'check')
        expect(check).toHaveBeenCalledTimes(1)
        const older = fakeRelease({ tag_name: 'client-v0.9.9' })
        await update(paths, oldTag, 'install')
        expect(older).toHaveBeenCalledTimes(1)
        expect(active()).toBe(oldTag)
        expect(pauseRunner).not.toHaveBeenCalled()
    })

    it('fails closed on drafts, other channels and missing digests', async () => {
        for (const change of [{ draft: true }, { prerelease: true }, { tag_name: 'custom-v1.0.10' }, { assets: [] }]) {
            fakeRelease(change)
            await expect(latestClient()).rejects.toThrow()
        }
        fakeRelease({}, '')
        await expect(latestClient()).rejects.toThrow()
    })

    it('rejects corrupt archives before touching the Runner or current version', async () => {
        fakeRelease({}, 'sha256:' + '0'.repeat(64))
        await expect(update(paths, oldTag, 'install')).rejects.toThrow('SHA-256')
        expect(active()).toBe(oldTag)
        expect(pauseRunner).not.toHaveBeenCalled()
        expect(readdirSync(paths.root).some(p => p.startsWith('.update-'))).toBe(false)
    })

    it('switches binaries without starting a stopped Runner or changing personal settings', async () => {
        const fetch = fakeRelease()
        await update(paths, oldTag, 'install')
        expect(active()).toBe(nextTag)
        expect(existsSync(join(paths.root, oldTag, paths.binary))).toBe(true)
        expect(resumeRunner).not.toHaveBeenCalled()
        expect(readFileSync(join(paths.home, 'settings.json'), 'utf8')).toBe('{"machineId":"test","cliApiToken":"canary"}')
        expect(JSON.stringify(fetch.mock.calls)).not.toContain('canary')
        await expect(install(paths, nextTag, 'https://other.invalid')).rejects.toThrow('different Hub')
    })

    it('defers a busy Runner and retries after it becomes idle', async () => {
        fakeRelease()
        vi.mocked(pauseRunner).mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(args)
        await expect(update(paths, oldTag, 'install')).rejects.toThrow('busy')
        expect(active()).toBe(oldTag)
        await update(paths, oldTag, 'install')
        expect(active()).toBe(nextTag)
        expect(resumeRunner).toHaveBeenCalledExactlyOnceWith(paths.home, join(paths.root, nextTag, paths.binary), nextTag, args)
    })

    it('restores the old binary and Runner if the replacement fails health checks', async () => {
        fakeRelease()
        vi.mocked(pauseRunner).mockResolvedValueOnce(args)
        vi.mocked(resumeRunner).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
        await expect(update(paths, oldTag, 'install')).rejects.toThrow('offline')
        expect(active()).toBe(oldTag)
        expect(resumeRunner).toHaveBeenLastCalledWith(paths.home, join(paths.root, oldTag, paths.binary), oldTag, args)
        expect(existsSync(join(paths.root, nextTag))).toBe(false)
    })

    it('only stages on Mac and keeps the known-good launcher through reconnect', async () => {
        const fetch = fakeRelease()
        const settings = readFileSync(join(paths.home, 'settings.json'))
        await update(paths, oldTag, updateMode([], 'darwin'))
        expect(readFileSync(paths.pending).equals(archive)).toBe(true)
        expect(active()).toBe(oldTag)
        expect(existsSync(join(paths.root, nextTag))).toBe(false)
        expect(pauseRunner).not.toHaveBeenCalled()
        expect(resumeRunner).not.toHaveBeenCalled()
        vi.mocked(pauseRunner).mockResolvedValueOnce(args)
        vi.mocked(resumeRunner).mockImplementationOnce(async () => {
            expect(active()).toBe(oldTag)
            return undefined
        })
        await update(paths, oldTag, { activate: nextTag })
        expect(fetch).toHaveBeenCalledTimes(3)
        expect(active()).toBe(nextTag)
        expect(existsSync(paths.pending)).toBe(false)
        expect(existsSync(join(paths.root, oldTag, paths.binary))).toBe(true)
        expect(readFileSync(join(paths.home, 'settings.json')).equals(settings)).toBe(true)
    })

    it('refuses absent, stale or changed staged bytes before touching the Runner', async () => {
        fakeRelease()
        await expect(update(paths, oldTag, { activate: nextTag })).rejects.toThrow('stage')
        await update(paths, oldTag, 'stage')
        await expect(update(paths, oldTag, { activate: 'client-v1.0.11' })).rejects.toThrow('differs')
        writeFileSync(paths.pending, Buffer.alloc(archive.length))
        await expect(update(paths, oldTag, { activate: nextTag })).rejects.toThrow('SHA-256')
        expect(pauseRunner).not.toHaveBeenCalled()
        expect(active()).toBe(oldTag)
    })

    it('keeps the staged release available after failed activation and rolls back to the old Runner', async () => {
        fakeRelease()
        await update(paths, oldTag, 'stage')
        vi.mocked(pauseRunner).mockResolvedValueOnce(args)
        vi.mocked(resumeRunner).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
        await expect(update(paths, oldTag, { activate: nextTag })).rejects.toThrow('offline')
        expect(active()).toBe(oldTag)
        expect(existsSync(paths.pending)).toBe(true)
        expect(resumeRunner).toHaveBeenLastCalledWith(paths.home, join(paths.root, oldTag, paths.binary), oldTag, args)
        await update(paths, oldTag, { activate: nextTag })
        expect(active()).toBe(nextTag)
    })

    it('preserves unknown existing launchers', async () => {
        const another = clientPaths(join(user, 'another'))
        mkdirSync(join(user, 'another', '.local', 'bin'), { recursive: true })
        writeFileSync(another.launcher, 'unrelated')
        await expect(install(another, oldTag, hub, binary(oldTag))).rejects.toThrow('unrelated')
        expect(readFileSync(another.launcher, 'utf8')).toBe('unrelated')
    })

    it('migrates the hand-built package only when the original Hub matches', async () => {
        const legacy = clientPaths(join(user, 'legacy'))
        mkdirSync(join(user, 'legacy', '.local', 'bin'), { recursive: true })
        mkdirSync(legacy.home)
        const settings = join(legacy.home, 'settings.json')
        writeFileSync(settings, '{"cliApiToken":"canary","machineId":"original"}')
        const launcher = `#!/bin/sh
export HAPI_API_URL="${hub}"
exec "$HOME/.local/share/hapi-senmora/ae5b6482/hapi" "$@"
`
        writeFileSync(legacy.launcher, launcher)
        await expect(install(legacy, nextTag, 'https://other.invalid', binary(nextTag))).rejects.toThrow()
        await install(legacy, nextTag, hub, binary(nextTag))
        expect(readFileSync(join(legacy.root, 'legacy-launcher'), 'utf8')).toBe(launcher)
        expect(readFileSync(settings, 'utf8')).toBe('{"cliApiToken":"canary","machineId":"original"}')
        expect(readFileSync(legacy.origin, 'utf8').trim()).toBe(hub)
    })
})
