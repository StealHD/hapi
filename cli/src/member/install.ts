import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { withSettingsFileLock } from '@hapi/protocol/settingsFileLock'
import { clientTag, downloadClient, extractClient, latestClient, newer, verifyClient, windowsPackageRelease } from './release'
import { macWorkspaceArgs, verifyMacWorkspaces } from '@/runtime/macWorkspace'
import { liveRunner, pauseRunner, resumeRunner, type Restart } from './runner'

export function clientPaths(user = homedir(), windows = process.platform === 'win32', local = process.env.LOCALAPPDATA) {
    const root = windows
        ? join(local || join(user, 'AppData', 'Local'), 'Programs', 'HAPI-Senmora')
        : join(user, '.local', 'share', 'hapi-senmora')
    const home = join(user, '.hapi-senmora')
    return {
        root, home, windows,
        launcher: windows ? join(root, 'hapi-senmora.cmd') : join(user, '.local', 'bin', 'hapi-senmora'),
        current: join(root, 'current'),
        pending: join(root, 'pending.zip'),
        origin: join(home, 'hub-origin'),
        binary: windows ? 'hapi.exe' : 'hapi'
    }
}
type Paths = ReturnType<typeof clientPaths>

export function hubOrigin(value: string) {
    const invalid = new Error('Supply only the HTTPS Hub origin, without credentials, path, query or fragment')
    let url: URL
    try { url = new URL(value) } catch { throw invalid }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
        /[?#\\\s]/.test(value)) throw invalid
    return url.origin
}

export function readHub(paths: Paths) {
    if (!existsSync(paths.origin)) throw new Error('Run install <https://hub> first')
    return hubOrigin(readFileSync(paths.origin, 'utf8').trim())
}

const unixLauncher = `#!/bin/sh
set -eu
umask 077
root="$HOME/.local/share/hapi-senmora"
IFS= read -r version < "$root/current"
exec "$root/$version/hapi" "$@"
`
const windowsLauncher = [
    '@echo off',
    'setlocal EnableExtensions DisableDelayedExpansion',
    'set "clientVersion="',
    'set /p "clientVersion="<"%~dp0current"',
    'if not defined clientVersion exit /b 1',
    '"%~dp0%clientVersion%\\hapi.exe" %*',
    'exit /b %ERRORLEVEL%', ''
].join('\r\n')

function atomicWrite(path: string, text: string, mode = 0o600) {
    const tmp = `${path}.${randomUUID()}.tmp`
    try {
        writeFileSync(tmp, text, { flag: 'wx', mode })
        renameSync(tmp, path)
    } finally {
        rmSync(tmp, { force: true })
    }
}

function currentTag(paths: Paths) {
    return clientTag.parse(readFileSync(paths.current, 'utf8').trim())
}

function stageBinary(paths: Paths, stage: string, tag: string) {
    const source = join(stage, paths.binary)
    chmodSync(source, 0o700)
    verifyClient(source, tag)
    const destination = join(paths.root, tag)
    if (existsSync(destination)) throw new Error(`Client folder already exists: ${destination}`)
    renameSync(stage, destination)
    return join(destination, paths.binary)
}

export async function install(paths: Paths, tag: string, address: string, source = process.execPath, roots: string[] = []) {
    clientTag.parse(tag)
    const hub = hubOrigin(address)
    await withSettingsFileLock(paths.current, async () => {
        if (existsSync(paths.origin) && readHub(paths) !== hub) throw new Error('This profile already uses a different Hub')
        if (existsSync(paths.current)) {
            if (currentTag(paths) === tag && readHub(paths) === hub) {
                if (roots.length) await verifyMacWorkspaces(join(paths.root, tag, paths.binary), roots)
                return
            }
            throw new Error('Already installed. Run hapi-senmora update.')
        }
        if (liveRunner(paths.home)) throw new Error('Stop the previous Runner before first installation')
        // Allow a one-time migration of the original per-user launcher, with the same Hub.
        const old = existsSync(paths.launcher) ? readFileSync(paths.launcher, 'utf8') : undefined
        const legacy = paths.windows ? join(paths.root, 'ae5b6482', 'hapi-senmora.cmd') : paths.launcher
        const legacyText = existsSync(legacy) ? readFileSync(legacy, 'utf8') : ''
        const known = paths.windows
            ? legacyText.includes('set "HAPI_HOME=%USERPROFILE%\\.hapi-senmora"') && legacyText.includes(`set "HAPI_API_URL=${hub}"`)
            : legacyText.includes('exec "$HOME/.local/share/hapi-senmora/ae5b6482/hapi" "$@"') && legacyText.includes(`export HAPI_API_URL="${hub}"`)
        if (old !== undefined && (paths.windows || !known)) throw new Error('An unrelated launcher already exists')
        if (!existsSync(paths.origin) && existsSync(join(paths.home, 'settings.json')) && !known) {
            throw new Error('Existing profile has no verified Hub binding. Check the original launcher.')
        }
        const stage = mkdtempSync(join(paths.root, '.install-'))
        try {
            copyFileSync(source, join(stage, paths.binary))
            const installed = stageBinary(paths, stage, tag)
            try {
                if (roots.length) await verifyMacWorkspaces(installed, roots)
                mkdirSync(paths.home, { recursive: true, mode: 0o700 })
                mkdirSync(dirname(paths.launcher), { recursive: true, mode: 0o700 })
                if (!existsSync(paths.origin)) atomicWrite(paths.origin, hub + '\n')
                if (old !== undefined) atomicWrite(join(paths.root, 'legacy-launcher'), old, 0o700)
                atomicWrite(paths.current, tag + '\n')
                atomicWrite(paths.launcher, paths.windows ? windowsLauncher : unixLauncher, 0o700)
            } catch (error) {
                rmSync(paths.current, { force: true })
                rmSync(join(paths.root, tag), { recursive: true, force: true })
                throw error
            }
        } finally {
            rmSync(stage, { recursive: true, force: true })
        }
    })
    console.log(`Installed ${tag} at ${paths.launcher}`)
}

export type UpdateMode = 'check' | 'stage' | 'install' | { activate: string; roots?: string[] }

export function updateMode(args: string[], platform = process.platform): UpdateMode {
    if (args.length === 0) return platform === 'darwin' ? 'stage' : 'install'
    if (args.length === 1 && args[0] === '--check') return 'check'
    if (platform === 'darwin' && args.length >= 2 && args[0] === '--activate') {
        const roots = macWorkspaceArgs(args.slice(2), platform)
        return { activate: clientTag.parse(args[1]), ...(roots.length ? { roots } : {}) }
    }
    throw new Error('Usage: hapi-senmora update [--check]' + (platform === 'darwin' ? ' or update --activate client-vX.Y.Z' : ''))
}

// Copy to a fresh private directory first. Only extract the exact bytes we hashed,
// even if the download cache is replaced while an update is being prepared.
async function verifiedPending(source: string, zip: string, asset: { size: number; digest: string }) {
    if (!existsSync(source)) throw new Error('Run update to stage the current release first')
    const st = lstatSync(source)
    if (!st.isFile() || st.size !== asset.size) throw new Error('Staged archive size or file type mismatch')
    copyFileSync(source, zip)
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(zip)) hash.update(bytes)
    if ('sha256:' + hash.digest('hex') !== asset.digest) throw new Error('Staged archive SHA-256 mismatch')
}

export async function update(paths: Paths, installed: string, mode: UpdateMode) {
    return applyUpdate(paths, installed, mode)
}

// Invoked by the extracted Windows member binary. Reuse the ordinary idle,
// rollback, identity and current-version checks for existing installations.
export async function installWindowsPackage(paths: Paths, bundled: string, archive: string) {
    if (!paths.windows || !archive) throw new Error('Expected a Windows client archive')
    return applyUpdate(paths, currentTag(paths), 'install', { bundled, archive })
}

async function applyUpdate(paths: Paths, installed: string, mode: UpdateMode, local?: { bundled: string; archive: string }) {
    const hub = readHub(paths)
    const release = local ? await windowsPackageRelease(local.bundled) : await latestClient()
    if (!newer(release.tag, installed)) {
        console.log(`Already current: ${installed}`)
        return
    }
    console.log(`${installed} -> ${release.tag}`)
    if (mode === 'check') return
    if (typeof mode === 'object' && mode.activate !== release.tag) {
        throw new Error('Requested version differs from latest. Run update again and review the new tag.')
    }

    await withSettingsFileLock(paths.current, async () => {
        if (currentTag(paths) !== installed) throw new Error('Run update from the current hapi-senmora launcher')
        const stage = mkdtempSync(join(paths.root, '.update-'))
        const zip = join(stage, release.asset.name)
        try {
            if (local) await verifiedPending(local.archive, zip, release.asset)
            else if (typeof mode === 'object') await verifiedPending(paths.pending, zip, release.asset)
            else await downloadClient(release, zip)
            if (mode === 'stage') {
                renameSync(zip, paths.pending)
                console.log('Verified download only. Runner and next login unchanged.')
                console.log('When at this Mac, run hapi-senmora update --activate ' + release.tag)
                console.log('If the Runner is stopped, also supply --workspace-root <absolute directory>.')
                return
            }
            extractClient(zip, join(stage, paths.binary))
            rmSync(zip)
            const candidate = stageBinary(paths, stage, release.tag)
            let restart: Restart | undefined
            let undoStart: (() => Promise<void>) | undefined
            try {
                // Test the candidate itself while the known-good Runner is still available.
                const check = typeof mode === 'object'
                    ? (running: string[]) => verifyMacWorkspaces(candidate, [...running, ...(mode.roots ?? [])])
                    : undefined
                restart = await pauseRunner(paths.home, installed, hub, check)
                // Keep the boot selector on the known-good version throughout startup.
                if (restart) undoStart = await resumeRunner(paths.home, candidate, release.tag, restart)
                atomicWrite(paths.current, release.tag + '\n')
            } catch (error) {
                if (currentTag(paths) !== installed) atomicWrite(paths.current, installed + '\n')
                if (restart) {
                    try {
                        await undoStart?.()
                        await resumeRunner(paths.home, join(paths.root, installed, paths.binary), installed, restart)
                    } catch {
                        throw new Error(`Restored ${installed} launcher. Runner recovery failed. Check runner status.`)
                    }
                }
                rmSync(dirname(candidate), { recursive: true, force: true })
                throw error
            }
            if (typeof mode === 'object') {
                try { rmSync(paths.pending, { force: true }) }
                catch { console.warn('Update succeeded but the staged archive could not be removed.') }
            }
            console.log(`Updated to ${release.tag}. ${restart ? 'Runner reconnected.' : 'Runner remains stopped.'}`)
        } finally {
            rmSync(stage, { recursive: true, force: true })
        }
    })
}
