import { getCliArgs } from '@/utils/cliArgs'

declare const HAPI_CLIENT_TAG: string
declare const HAPI_CLIENT_SHA: string

async function main() {
    const args = getCliArgs()
    if (process.platform === 'win32' && process.env.HAPI_WIN_ANSWER_LAUNCH) {
        const { clientPaths } = await import('./install')
        const { isWindowsAdapterInvocation } = await import('./windowsDesktopLaunch')
        if (!isWindowsAdapterInvocation(process.execPath, process.env.HAPI_WIN_ANSWER_BINARY ?? '',
            process.env.HAPI_WIN_ANSWER_PROFILE ?? '', clientPaths().home, process.env.HAPI_WIN_ANSWER_LAUNCH)) {
            throw new Error('Windows desktop launch identity mismatch.')
        }
        process.env.HAPI_HOME = process.env.HAPI_WIN_ANSWER_PROFILE
        const { runWindowsDesktopAdapter } = await import('../codex/shared/windowsDesktopAdapter')
        return runWindowsDesktopAdapter(args)
    }
    if (args[0] === '--version' || args[0] === '-v') {
        console.log(`hapi-senmora ${HAPI_CLIENT_TAG} ${HAPI_CLIENT_SHA}`)
        return
    }
    const { clientPaths, hubOrigin, install, readHub, update, updateMode } = await import('./install')
    const paths = clientPaths()
    process.env.HAPI_HOME = paths.home
    process.env.HAPI_SENMORA_CLIENT_TAG = HAPI_CLIENT_TAG
    delete process.env.CLI_API_TOKEN
    delete process.env.HAPI_API_FALLBACK_URLS
    delete process.env.HAPI_EXTRA_HEADERS_JSON
    delete process.env.HAPI_CLI_EXECUTABLE
    // A fresh installation has no binding yet. The probe never connects to the Hub.
    if (args[0] === '__mac-workspace-check') {
        await import('../bootstrap')
        return
    }
    if (args[0] === 'install') {
        if (!args[1]) throw new Error('Usage: hapi install <https://hub> [--workspace-root <directory>]')
        const { macWorkspaceArgs } = await import('@/runtime/macWorkspace')
        const hub = hubOrigin(args[1])
        const roots = macWorkspaceArgs(args.slice(2))
        if (process.platform === 'darwin' && !roots.length && process.stdin.isTTY && process.stdout.isTTY) {
            const { createInterface } = await import('node:readline/promises')
            const prompt = createInterface({ input: process.stdin, output: process.stdout })
            try {
                const dir = (await prompt.question('Project folder to check now (absolute path, Enter to defer): ')).trim()
                if (dir) roots.push(...macWorkspaceArgs(['--workspace-root', dir]))
            } finally {
                prompt.close()
            }
        }
        await install(paths, HAPI_CLIENT_TAG, hub, process.execPath, roots)
        if (process.platform === 'darwin' && !roots.length) {
            console.log('Workspace access not checked. Before leaving, run hapi-senmora runner check-access --workspace-root <absolute directory>.')
        }
        console.log('After auth login, run projects enable to sync Codex projects and read conversations from this device.')
        return
    }
    if (['help', '-h', '--help'].includes(args[0])) {
        console.log('hapi install <https://hub>    Install this client for the current user')
        console.log('hapi-senmora update --check   Check the latest stable version')
        if (process.platform === 'darwin') {
            console.log('Mac setup: append --workspace-root <absolute directory> to install to verify access now.')
            console.log('hapi-senmora runner check-access --workspace-root <directory>   Check without restarting')
            console.log('hapi-senmora update           Download and verify only. Keep the current Runner.')
            console.log('hapi-senmora update --activate client-vX.Y.Z   Install a staged release while at this Mac')
        } else console.log('hapi-senmora update           Install the latest stable version')
        if (process.platform === 'win32') console.log('hapi-senmora codex-desktop launch   Open an opt-in Windows answer session')
        console.log('hapi-senmora projects status | enable [--home <directory>] | disable')
        console.log('hapi-senmora auth login      Authorize this Runner with your Key and phone code when required')
        console.log(process.platform === 'win32'
            ? 'hapi-senmora runner start [--workspace-root <directory>]'
            : 'hapi-senmora runner start --workspace-root <directory>')
        console.log('hapi-senmora runner status | stop | list')
        return
    }
    process.env.HAPI_API_URL = readHub(paths)
    if (process.platform === 'win32' && args.length === 2 && args[0] === 'codex-desktop' && args[1] === 'launch') {
        const { selectedProjectHome } = await import('./projectPreferences')
        const { readSettings } = await import('@/persistence')
        const home = selectedProjectHome((await readSettings()).cliApiToken)
        if (!home) throw new Error('Confirm project sync for this Windows profile first.')
        const { launchWindowsDesktop } = await import('./windowsDesktopLaunch')
        return launchWindowsDesktop(paths.home, home)
    }
    if (args[0] === 'projects') {
        const { configureProjects } = await import('./projectPreferences')
        return configureProjects(args.slice(1), paths.home)
    }
    if (args[0] === 'update') {
        const mode = updateMode(args.slice(1))
        const { ensureLoopbackProxyBypass } = await import('@/utils/proxyEnv')
        ensureLoopbackProxyBypass()
        return update(paths, HAPI_CLIENT_TAG, mode)
    }
    if (['hub', 'server'].includes(args[0])) throw new Error('This client connects to an existing Hub')
    if (process.platform !== 'win32' && args[0] === 'runner' && ['start', 'start-sync'].includes(args[1]) &&
        !args.some(arg => arg === '--workspace-root' || arg.startsWith('--workspace-root='))) {
        throw new Error('Choose a project explicitly with --workspace-root <directory>')
    }
    await import('../bootstrap')
}

await main().catch(error => {
    console.error('hapi-senmora:', error instanceof Error ? error.message : 'Client operation failed')
    process.exitCode = 1
})
