import { spawn } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { DISCLAIM_RESPONSIBILITY_ENV } from '@/runtime/disclaimExec'
import { getHapiRunnerProcessIdentity, probeProcessLiveness } from '@/utils/process'
import { hashRunnerCliApiToken, isRunnerStateCompatibleWithIdentity } from '@/runner/runnerIdentity'

const stateSchema = z.object({
    pid: z.number().int().positive(),
    httpPort: z.number().int().min(1).max(65535),
    startedWithArgv: z.array(z.string()),
    startedWithCodexBin: z.string().optional(),
    startedWithSupervisor: z.boolean().optional(),
    startedWithVersionHandoffDisabled: z.boolean().optional(),
    startedWithApiUrl: z.string(),
    startedWithMachineId: z.string(),
    startedWithCliApiTokenHash: z.string(),
    startedWithExtraHeadersHash: z.string().optional()
})
type State = z.infer<typeof stateSchema>

function stateFile(home: string): State | undefined {
    const path = join(home, 'runner.state.json')
    if (!existsSync(path)) return
    try {
        return stateSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    } catch {
        throw new Error('Cannot verify Runner state. Check runner status before updating.')
    }
}

export function restartArgs(argv: string[], platform = process.platform, verifyInCandidate = false): string[] {
    const [command, mode, ...args] = argv
    const invalid = new Error('Cannot safely restore workspace roots. Stop the Runner manually before updating.')
    if (command !== 'runner' || mode !== 'start-sync' || (!args.length && platform !== 'win32') || args.length % 2) throw invalid
    for (let i = 0; i < args.length; i += 2) {
        if (args[i] !== '--workspace-root' || !isAbsolute(args[i + 1]) || (!verifyInCandidate && !statSync(args[i + 1]).isDirectory())) {
            throw invalid
        }
    }
    return argv
}

async function control(state: State, tag: string, stopIfIdle: boolean) {
    const response = await fetch(`http://127.0.0.1:${state.httpPort}/client-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pid: state.pid, tag, stopIfIdle }),
        redirect: 'error',
        signal: AbortSignal.timeout(3000)
    })
    if (!response.ok) throw new Error('Runner does not support safe updates. Stop it manually first.')
    return z.object({ status: z.enum(['connected', 'offline', 'busy', 'stopping']) }).parse(await response.json()).status
}

async function stopIdle(state: State, tag: string) {
    if (getHapiRunnerProcessIdentity(state.pid) !== 'runner') throw new Error('Cannot confirm Runner identity')
    const status = await control(state, tag, true)
    if (status !== 'stopping') throw new Error('Runner has active sessions or pending work. Retry when idle.')
    for (let i = 0; i < 60; i++) {
        await delay(150)
        if (probeProcessLiveness(state.pid) === 'exited') return
    }
    throw new Error('Runner did not stop in time. Check runner status.')
}

export function liveRunner(home: string) {
    const state = stateFile(home)
    if (state && probeProcessLiveness(state.pid) !== 'exited') return state
    const lock = join(home, 'runner.state.json.lock')
    if (existsSync(lock)) {
        const pid = Number(readFileSync(lock, 'utf8').trim())
        if (!Number.isSafeInteger(pid) || pid < 1 || probeProcessLiveness(pid) !== 'exited') {
            throw new Error('Runner lock present. Check runner status.')
        }
    }
    return undefined
}

export async function pauseRunner(home: string, tag: string, hub: string, check?: (roots: string[]) => Promise<void>) {
    const state = liveRunner(home)
    if (!state) {
        await check?.([])
        if (check && liveRunner(home)) throw new Error('Runner started during the folder check. Retry when idle.')
        return
    }
    const argv = restartArgs(state.startedWithArgv, process.platform, !!check)
    if (state.startedWithVersionHandoffDisabled || state.startedWithSupervisor ||
        process.env.HAPI_DISABLE_VERSION_HANDOFF === '1' || process.env.HAPI_RUNNER_SUPERVISED === '1') {
        throw new Error('Runner is supervised externally. Stop it before updating.')
    }
    const { readSettings } = await import('@/persistence')
    const settings = await readSettings()
    if (!isRunnerStateCompatibleWithIdentity(state, {
        apiUrl: hub,
        machineId: settings.machineId,
        cliApiTokenHash: hashRunnerCliApiToken(settings.cliApiToken)
    })) throw new Error('Runner identity changed. Check runner status before updating.')
    if (await control(state, tag, false) !== 'connected') throw new Error('Runner is offline. Retry when connected.')
    // Do not interrupt the live Runner if the persisted login was revoked.
    const { initializeToken } = await import('@/ui/tokenInit')
    const { preflightRunner } = await import('@/ui/runnerLogin')
    await initializeToken()
    await preflightRunner()
    if (check) {
        await check(argv.slice(2).filter((_, i) => i % 2 === 1))
        const live = liveRunner(home)
        if (live?.pid !== state.pid || live.httpPort !== state.httpPort ||
            JSON.stringify(live.startedWithArgv) !== JSON.stringify(argv)) {
            throw new Error('Runner changed during the folder check. Retry when idle.')
        }
    }
    await stopIdle(state, tag)
    return { argv, codexBin: state.startedWithCodexBin }
}

export type Restart = { argv: string[]; codexBin?: string }

export async function resumeRunner(home: string, binary: string, tag: string, restart: Restart): Promise<(() => Promise<void>) | undefined> {
    if (liveRunner(home)) throw new Error('Another Runner started during update')
    const env = { ...process.env }
    if (process.platform === 'darwin') env[DISCLAIM_RESPONSIBILITY_ENV] = String(process.pid)
    if (restart.codexBin) env.HAPI_CODEX_APP_SERVER_BIN = restart.codexBin
    else delete env.HAPI_CODEX_APP_SERVER_BIN
    const child = spawn(binary, restart.argv, { detached: true, stdio: 'ignore', windowsHide: true, env })
    let spawnFailed = false
    child.on('error', () => { spawnFailed = true })
    child.unref()
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
        await delay(300)
        if (spawnFailed || child.exitCode !== null || child.signalCode !== null) break
        const state = stateFile(home)
        if (state && state.pid === child.pid && await control(state, tag, false).catch(() => null) === 'connected') {
            // If persisting the boot selector fails, roll back only this idle process.
            return async () => {
                if (child.exitCode !== null || child.signalCode !== null) return
                const current = liveRunner(home)
                if (current && current.pid === child.pid) await stopIdle(current, tag)
            }
        }
    }
    // Never stop another process or a replacement that already accepted work.
    const state = liveRunner(home)
    if (state && state.pid === child.pid) await stopIdle(state, tag)
    throw new Error('Replacement Runner could not connect to the Hub')
}
