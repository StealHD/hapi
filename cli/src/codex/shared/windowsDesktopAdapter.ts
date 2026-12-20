import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile, writeFile, realpath } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { serveWindowsAnswers } from './windowsAnswerOwner'
import { record } from './gateway'

// Only the desktop launched explicitly with this adapter receives these launch
// variables. Preserve its original stdio connection, startup args and prompts.
export async function runWindowsDesktopAdapter(args: string[]) {
    const launch = process.env.HAPI_WIN_ANSWER_LAUNCH
    const binary = process.env.HAPI_WIN_ANSWER_BINARY
    const profile = process.env.HAPI_WIN_ANSWER_PROFILE
    const home = process.env.CODEX_HOME
    if (
        process.platform !== 'win32' ||
        !launch ||
        !/^[a-f0-9]{64}$/.test(launch) ||
        !binary ||
        !profile ||
        !home ||
        ![binary, profile, home].every(isAbsolute) ||
        resolve(binary) === process.execPath
    ) {
        throw new Error('Invalid Windows desktop adapter configuration')
    }
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
        if (/^(?:HAPI_|CLI_API_TOKEN$|CODEX_CLI_PATH$)/i.test(key)) delete env[key]
    }
    env.CODEX_APP_RUNTIME_CLI_PATH = binary
    const serving =
        args.includes('app-server') &&
        !args.some(
            (a) =>
                [
                    '--version',
                    '--help',
                    '--print-startup-config',
                    '--startup-oauth',
                    '--listen',
                    'daemon',
                    'proxy',
                    'generate-ts',
                    'generate-json-schema'
                ].includes(a) || a.startsWith('--listen=')
        )
    if (!serving) {
        const probe = spawn(binary, args, { stdio: 'inherit', windowsHide: true, env })
        const [code] = await once(probe, 'exit')
        process.exitCode = code ?? 1
        return
    }

    const child = spawn(binary, args, { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
    const prefix = 'hapi-answer-' + randomUUID() + '-'
    let index = 0
    let stopped = false
    let initId: unknown
    let confirmed = false
    let opening: Promise<() => Promise<void>> | undefined
    const requests = new Map<string, (response?: Record<string, unknown>) => void>()
    const rpc = (method: string, params: Record<string, unknown>) =>
        new Promise<unknown>((resolve, reject) => {
            if (stopped || !child.stdin.writable) return reject(new Error('Desktop disconnected'))
            const id = prefix + ++index
            const timer = setTimeout(() => requests.get(id)?.(), 5000)
            requests.set(id, (reply) => {
                clearTimeout(timer)
                requests.delete(id)
                if (reply && !reply.error) resolve(reply.result)
                else reject(new Error('Desktop did not confirm request'))
            })
            child.stdin.write(JSON.stringify({ id, method, params }) + '\n', (err) => {
                if (err) requests.get(id)?.()
            })
        })
    const end = () => {
        if (stopped) return
        stopped = true
        for (const cancel of requests.values()) cancel()
        if (opening) void opening.then((close) => close()).catch(() => {})
        if (child.stdin.writable) child.stdin.end()
    }
    child.stdin.on('error', end)
    child.on('error', end)
    const fromApp = createInterface({ input: process.stdin, crlfDelay: Infinity })
    const fromCli = createInterface({ input: child.stdout, crlfDelay: Infinity })
    fromApp.on('line', (line) => {
        if (stopped) return
        if (!confirmed && initId === undefined) {
            try {
                const req = JSON.parse(line)
                if (req.method === 'initialize' && req.id != null && req.params?.clientInfo?.name === 'Codex Desktop')
                    initId = req.id
            } catch {
                /* The native CLI owns desktop protocol errors. */
            }
        }
        if (!child.stdin.write(line + '\n')) fromApp.pause()
    })
    child.stdin.on('drain', () => fromApp.resume())
    fromApp.on('close', end)
    fromCli.on('line', (line) => {
        if (line.includes(prefix) || (!confirmed && initId !== undefined)) {
            try {
                const r = JSON.parse(line)
                if (typeof r.id === 'string' && r.id.startsWith(prefix) && !r.method) {
                    requests.get(r.id)?.(r)
                    return
                }
                if (!confirmed && initId !== undefined && r.id === initId && !r.method && !r.error) {
                    confirmed = true
                    const nativeHome = record(r.result).codexHome
                    if (typeof nativeHome === 'string' && !stopped) {
                        opening = (async () => {
                            if ((await realpath(nativeHome)) !== (await realpath(home)))
                                throw new Error('Wrong native home')
                            // Only the verified launcher can publish this desktop instance.
                            // It checks the real process tree before acknowledging the PID.
                            const path = (step: string) =>
                                join(
                                    profile,
                                    'windows-owner-' + step + '-' + launch + '.' + (step === 'ready' ? 'json' : 'txt')
                                )
                            const pid = String(process.pid)
                            await writeFile(path('ready'), JSON.stringify({ pid: process.pid, binary, home }), {
                                flag: 'wx',
                                mode: 0o600
                            })
                            const deadline = Date.now() + 40_000
                            while (!stopped && Date.now() < deadline) {
                                const allowed = await readFile(path('allow'), 'utf8').catch(() => null)
                                if (allowed === pid && !stopped) {
                                    const close = await serveWindowsAnswers(profile, home, binary, rpc)
                                    try {
                                        await writeFile(path('up'), pid, { flag: 'wx', mode: 0o600 })
                                    } catch (error) {
                                        await close()
                                        throw error
                                    }
                                    return close
                                }
                                await wait(100)
                            }
                            throw new Error('Desktop handshake not confirmed')
                        })()
                        void opening.catch(() => process.stderr.write('Windows answer adapter unavailable.\n'))
                    }
                }
            } catch {
                /* Preserve every ordinary desktop line. */
            }
        }
        if (!process.stdout.write(line + '\n')) fromCli.pause()
    })
    process.stdout.on('drain', () => fromCli.resume())
    const [code] = await once(child, 'close').finally(() => {
        end()
        fromApp.close()
        process.stdin.pause()
    })
    process.exitCode = code ?? 1
}
