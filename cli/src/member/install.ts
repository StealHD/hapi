import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { withSettingsFileLock } from '@hapi/protocol/settingsFileLock'
import { clientTag, downloadClient, extractClient, latestClient, newer, verifyClient } from './release'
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

export async function install(paths: Paths, tag: string, address: string, source = process.execPath) {
    clientTag.parse(tag)
    const hub = hubOrigin(address)
    await withSettingsFileLock(paths.current, async () => {
        if (existsSync(paths.origin) && readHub(paths) !== hub) throw new Error('This profile already uses a different Hub')
        if (existsSync(paths.current)) {
            if (currentTag(paths) === tag && readHub(paths) === hub) return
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
            stageBinary(paths, stage, tag)
            try {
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

export async function update(paths: Paths, installed: string, check: boolean) {
    const hub = readHub(paths)
    const release = await latestClient()
    if (!newer(release.tag, installed)) {
        console.log(`Already current: ${installed}`)
        return
    }
    console.log(`${installed} -> ${release.tag}`)
    if (check) return

    await withSettingsFileLock(paths.current, async () => {
        if (currentTag(paths) !== installed) throw new Error('Run update from the current hapi-senmora launcher')
        const stage = mkdtempSync(join(paths.root, '.update-'))
        const zip = join(stage, release.asset.name)
        try {
            await downloadClient(release, zip)
            extractClient(zip, join(stage, paths.binary))
            rmSync(zip)
            const candidate = stageBinary(paths, stage, release.tag)
            let restart: Restart | undefined
            try {
                restart = await pauseRunner(paths.home, installed, hub)
                atomicWrite(paths.current, release.tag + '\n')
                if (restart) await resumeRunner(paths.home, candidate, release.tag, restart)
            } catch (error) {
                if (currentTag(paths) !== installed) atomicWrite(paths.current, installed + '\n')
                if (restart) {
                    try {
                        await resumeRunner(paths.home, join(paths.root, installed, paths.binary), installed, restart)
                    } catch {
                        throw new Error(`Restored ${installed} launcher. Runner recovery failed. Check runner status.`)
                    }
                }
                rmSync(dirname(candidate), { recursive: true, force: true })
                throw error
            }
            console.log(`Updated to ${release.tag}. ${restart ? 'Runner reconnected.' : 'Runner remains stopped.'}`)
        } finally {
            rmSync(stage, { recursive: true, force: true })
        }
    })
}
