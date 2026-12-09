import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clientPaths, hubOrigin, install, update } from './install'
import { clientTarget, latestClient, newer } from './release'
import { pauseRunner, restartArgs, resumeRunner } from './runner'

vi.mock('./runner', async (original) => ({
    ...await original<typeof import('./runner')>(),
    pauseRunner: vi.fn(),
    resumeRunner: vi.fn()
}))

const oldTag = 'client-v1.0.9'
const nextTag = 'client-v1.0.10'
const hub = 'https://example.invalid:3445'

describe('member channel', () => {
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

    it('checks without downloading and never downgrades', async () => {
        const check = fakeRelease()
        await update(paths, oldTag, true)
        expect(check).toHaveBeenCalledTimes(1)
        const older = fakeRelease({ tag_name: 'client-v0.9.9' })
        await update(paths, oldTag, false)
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
        await expect(update(paths, oldTag, false)).rejects.toThrow('SHA-256')
        expect(active()).toBe(oldTag)
        expect(pauseRunner).not.toHaveBeenCalled()
        expect(readdirSync(paths.root).some(p => p.startsWith('.update-'))).toBe(false)
    })

    it('switches binaries without starting a stopped Runner or changing personal settings', async () => {
        const fetch = fakeRelease()
        await update(paths, oldTag, false)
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
        await expect(update(paths, oldTag, false)).rejects.toThrow('busy')
        expect(active()).toBe(oldTag)
        await update(paths, oldTag, false)
        expect(active()).toBe(nextTag)
        expect(resumeRunner).toHaveBeenCalledExactlyOnceWith(paths.home, join(paths.root, nextTag, paths.binary), nextTag, args)
    })

    it('restores the old binary and Runner if the replacement fails health checks', async () => {
        fakeRelease()
        vi.mocked(pauseRunner).mockResolvedValueOnce(args)
        vi.mocked(resumeRunner).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
        await expect(update(paths, oldTag, false)).rejects.toThrow('offline')
        expect(active()).toBe(oldTag)
        expect(resumeRunner).toHaveBeenLastCalledWith(paths.home, join(paths.root, oldTag, paths.binary), oldTag, args)
        expect(existsSync(join(paths.root, nextTag))).toBe(false)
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
