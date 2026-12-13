import { createHash } from 'node:crypto'
import { configuration } from '@/configuration'
import type { Settings } from '@/persistence'

/** Device credentials are transport-only. Keep CLI identity stable for project sync,
 * local Runner supervision and desktop runtime ownership. */
export type RunnerAuth = {
    hub: string
    machineId: string
    keyHash: string
    deviceId: string
    runnerToken: string
}

export const hubBase = (url: string) => url.trim().replace(/\/+$/, '')
export const keyHash = (key: string) => createHash('sha256').update(key.trim()).digest('hex')

export function savedRunnerAuth(settings: Settings, key: string, url: string): RunnerAuth | undefined {
    const auth = settings.runnerAuth
    if (!auth || !key || !settings.machineId || auth.machineId !== settings.machineId ||
        auth.keyHash !== keyHash(key) || auth.hub !== hubBase(url) || !auth.deviceId ||
        typeof auth.runnerToken !== 'string' || !auth.runnerToken.startsWith('hr_')) return
    return auth
}

let active: RunnerAuth | undefined

export function selectRunnerAuth(settings: Settings, key: string): void {
    active = savedRunnerAuth(settings, key, configuration.apiUrl)
    if (settings.runnerAuth && !active && settings.runnerAuth.keyHash === keyHash(key)) {
        throw new Error('Saved Runner authorization does not match this Hub or machine. Check HAPI_API_URL and run hapi auth login.')
    }
}

export function cliCredential(key: string): string {
    if (!active || active.keyHash !== keyHash(key)) return key
    if (active.hub !== hubBase(configuration.apiUrl)) throw new Error('Runner authorization belongs to another Hub.')
    return active.runnerToken
}

export function helperAuthBody(url: string, token: string): { runnerToken: string } | { accessToken: string } {
    if (!active || token !== active.runnerToken) return { accessToken: token }
    if (active.hub !== hubBase(url)) throw new Error('Runner authorization belongs to another Hub.')
    return { runnerToken: token }
}

export function redactRunnerToken(value: string): string {
    return active ? value.replaceAll(active.runnerToken, '[REDACTED]') : value
}
