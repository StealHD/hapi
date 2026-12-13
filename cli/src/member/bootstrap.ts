import { getCliArgs } from '@/utils/cliArgs'

declare const HAPI_CLIENT_TAG: string
declare const HAPI_CLIENT_SHA: string

async function main() {
    const args = getCliArgs()
    if (args[0] === '--version' || args[0] === '-v') {
        console.log(`hapi-senmora ${HAPI_CLIENT_TAG} ${HAPI_CLIENT_SHA}`)
        return
    }
    const { clientPaths, install, readHub, update } = await import('./install')
    const paths = clientPaths()
    process.env.HAPI_HOME = paths.home
    process.env.HAPI_SENMORA_CLIENT_TAG = HAPI_CLIENT_TAG
    delete process.env.CLI_API_TOKEN
    delete process.env.HAPI_API_FALLBACK_URLS
    delete process.env.HAPI_EXTRA_HEADERS_JSON
    delete process.env.HAPI_CLI_EXECUTABLE
    if (args[0] === 'install') {
        if (args.length !== 2) throw new Error('Usage: hapi install <https://hub>')
        await install(paths, HAPI_CLIENT_TAG, args[1])
        console.log('After auth login, run projects enable to sync Codex projects and read conversations from this device.')
        return
    }
    if (['help', '-h', '--help'].includes(args[0])) {
        console.log('hapi install <https://hub>    Install this client for the current user')
        console.log('hapi-senmora update [--check] Check or install the latest stable client')
        console.log('hapi-senmora projects status | enable [--home <directory>] | disable')
        console.log('hapi-senmora auth login      Authorize this Runner with your Key and phone code when required')
        console.log(process.platform === 'win32'
            ? 'hapi-senmora runner start [--workspace-root <directory>]'
            : 'hapi-senmora runner start --workspace-root <directory>')
        console.log('hapi-senmora runner status | stop | list')
        return
    }
    process.env.HAPI_API_URL = readHub(paths)
    if (args[0] === 'projects') {
        const { configureProjects } = await import('./projectPreferences')
        return configureProjects(args.slice(1), paths.home)
    }
    if (args[0] === 'update') {
        if (args.length > 2 || (args.length === 2 && args[1] !== '--check')) {
            throw new Error('Usage: hapi-senmora update [--check]')
        }
        const { ensureLoopbackProxyBypass } = await import('@/utils/proxyEnv')
        ensureLoopbackProxyBypass()
        return update(paths, HAPI_CLIENT_TAG, args[1] === '--check')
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
