import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { access, chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import WebSocket from 'ws'
import { configuration } from '@/configuration'
import { getHappyCliCommand } from '@/utils/spawnHappyCLI'
import { CODEX_WEBSOCKET_MAX_PAYLOAD } from '../websocketLimits'
import { desktopBinary, desktopDirectory, desktopFlag } from './desktopConfig'
import { codexHome } from './registry'
import { validateAttachedEndpoint } from './attached'

const app = '/Applications/ChatGPT.app'
const marker = () => join(desktopDirectory(), 'socket.json')
const exec = promisify(execFile)

export async function desktopEndpoint(): Promise<string | undefined> {
    try {
        const value = JSON.parse(await readFile(marker(), 'utf8'))
        if (value.home === codexHome()) return await validateAttachedEndpoint(value.endpoint)
    } catch { /* Ordinary Dock launch or stale socket. Never connect to a remote fallback. */ }
    return undefined
}

export function serverArgs(args: string[], endpoint: string): string[] | null {
    const start = args.indexOf('app-server')
    // ChatGPT probes startup config and OAuth with one-shot app-server
    // commands before starting the persistent stdio transport.
    if (args.includes('--print-startup-config') || args.includes('--startup-oauth')) return null
    if (start === -1 || args.includes('--help') || args.includes('--version')
        || ['generate-ts', 'generate-json-schema', 'proxy'].includes(args[start + 1])) return null
    const result = args.slice(0, start + 1)
    for (let i = start + 1; i < args.length; i++) {
        if (args[i] === '--stdio' || args[i] === '--listen=stdio://') continue
        if (args[i] === '--listen' && args[i + 1] === 'stdio://') { i++; continue }
        if (args[i] === '--listen' || args[i].startsWith('--listen=')) return null
        result.push(args[i])
    }
    return [...result, '--listen', endpoint]
}

// The app still speaks JSONL over its own stdio. Only this adapter owns the private server.
export async function runDesktopAdapter(args: string[]): Promise<void> {
    const env = { ...process.env }
    delete env.CODEX_CLI_PATH
    if (!serverArgs(args, '')) {
        const child = spawn(desktopBinary, args, { env, stdio: 'inherit' })
        const [code] = await once(child, 'exit')
        process.exitCode = code ?? 1
        return
    }
    const dir = await mkdtemp('/tmp/hapi-desktop-')
    const endpoint = 'unix://' + join(dir, 'codex.sock')
    const child = spawn(desktopBinary, serverArgs(args, endpoint)!, { env, stdio: ['ignore', 'ignore', 'inherit'] })
    let socket: WebSocket | undefined
    let stopped = false
    let done!: () => void
    const stop = () => { stopped = true; done() }
    const finished = new Promise<void>(resolve => { done = resolve })
    child.once('exit', stop)
    child.once('error', stop)
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
    try {
        for (let i = 0; ; i++) {
            if (stopped) throw new Error('Desktop Codex exited before startup')
            try { await validateAttachedEndpoint(endpoint); break }
            catch (e) { if (i >= 200) throw e; await delay(50) }
        }
        const ws = socket = new WebSocket('ws+unix://' + endpoint.slice(7) + ':/', {
            headers: { Host: 'localhost' }, maxPayload: CODEX_WEBSOCKET_MAX_PAYLOAD, perMessageDeflate: false, handshakeTimeout: 10_000
        })
        ws.once('error', stop)
        ws.once('close', stop)
        ws.on('message', data => {
            if (!process.stdout.write(data.toString() + '\n')) {
                ws.pause()
                process.stdout.once('drain', () => ws.resume())
            }
        })
        await once(ws, 'open')
        await mkdir(desktopDirectory(), { recursive: true, mode: 0o700 })
        const tmp = marker() + '.' + randomUUID()
        await writeFile(tmp, JSON.stringify({ home: codexHome(), endpoint }), { mode: 0o600 })
        await rename(tmp, marker())
        const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
        input.on('line', line => { if (line && ws.readyState === WebSocket.OPEN) ws.send(line) })
        input.once('close', stop)
        await finished
        input.close()
        process.stdin.pause()
    } finally {
        process.off('SIGTERM', stop)
        process.off('SIGINT', stop)
        socket?.terminate()
        if (child.pid && child.exitCode === null && child.signalCode === null) {
            const exited = once(child, 'exit').catch(() => {})
            child.kill('SIGTERM')
            const force = setTimeout(() => child.kill('SIGKILL'), 3000)
            await exited
            clearTimeout(force)
        }
        try {
            if (JSON.parse(await readFile(marker(), 'utf8')).endpoint === endpoint) await rm(marker())
        } catch { /* Another launch may have replaced the marker. */ }
        await rm(dir, { recursive: true, force: true })
    }
}

export async function configureCooperation(action: 'enable' | 'disable' | 'launch'): Promise<void> {
    if (action === 'disable') {
        await rm(desktopFlag(), { force: true })
        console.log('Desktop cooperation disabled. Restart the HAPI runner and open ChatGPT normally.')
        return
    }
    await access(desktopBinary, constants.X_OK)
    await mkdir(desktopDirectory(), { recursive: true, mode: 0o700 })
    if (action === 'enable') {
        await writeFile(desktopFlag(), '1\n', { mode: 0o600 })
        console.log('Desktop cooperation enabled. Restart the HAPI runner to start indexing.')
        return
    }
    // The Electron process name can differ from the app name. Launch Services
    // would otherwise just activate the running instance and ignore --env.
    const { stdout } = await exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
        "ObjC.import('AppKit'); Number($.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.openai.codex').count)"
    ], { timeout: 10_000 })
    if (stdout.trim() !== '0') throw new Error('Quit ChatGPT before launching it with HAPI. The running app was left untouched.')
    const launcher = join(desktopDirectory(), 'codex')
    const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'"
    const { command, args } = getHappyCliCommand(['__desktop-adapter'])
    const script = ['#!/bin/sh', 'export HAPI_HOME=' + quote(configuration.happyHomeDir),
        'exec ' + [command, ...args].map(quote).join(' ') + ' "$@"', ''].join('\n')
    const temp = launcher + '.' + randomUUID()
    await writeFile(temp, script, { mode: 0o700 })
    await chmod(temp, 0o700)
    await rename(temp, launcher)
    await exec('/usr/bin/open', ['-a', app, '--env', 'CODEX_CLI_PATH=' + launcher, '--env', 'CODEX_HOME=' + codexHome(),
        '--env', 'CODEX_APP_SERVER_USE_LOCAL_DAEMON=0'])
}
