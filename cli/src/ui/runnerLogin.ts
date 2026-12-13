import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { getAuthToken } from '@/api/auth'
import { buildHubRequestHeaders } from '@/api/hubExtraHeaders'
import { hubBase, keyHash, savedRunnerAuth, selectRunnerAuth, type RunnerAuth } from '@/api/runnerCredentials'
import { configuration } from '@/configuration'
import { readSettings, updateSettings, type Settings } from '@/persistence'

const loginHint = 'Run hapi auth login in an interactive terminal to authorize this Runner.'
const enrollmentHint = 'Set up your authenticator by signing in to HAPI on the web with your personal key first. Then run hapi auth login with a fresh phone code.'

// readline's terminal mode puts stdin into raw mode. Discard its echo for
// both the long-lived access key and the short-lived authenticator code.
async function readSecret(prompt: string): Promise<string> {
    if (!stdin.isTTY) throw new Error(loginHint)
    const muted = new Writable({ write(_chunk, _encoding, done) { done() } })
    const rl = createInterface({ input: stdin, output: muted, terminal: true, historySize: 0 })
    const abort = new AbortController()
    rl.once('SIGINT', () => abort.abort())
    try {
        stdout.write(prompt)
        return (await rl.question('', { signal: abort.signal })).trim()
    } finally {
        rl.close()
        stdout.write('\n')
    }
}

function request(path: string, options: RequestInit): Promise<Response> {
    return fetch(hubBase(configuration.apiUrl) + path, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(10_000)
    })
}

async function post(path: string, body: object) {
    const res = await request(path, {
        method: 'POST',
        headers: buildHubRequestHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(body)
    })
    const data = await res.json().catch(() => null) as Record<string, unknown> | null
    if (res.status === 429) throw new Error('Too many authentication attempts. Wait and retry.')
    if (data?.error === 'mfa_enrollment_required') throw new Error(enrollmentHint)
    return { res, data }
}

function checkCredential(token: string) {
    return request('/cli/features', {
        headers: buildHubRequestHeaders({ Authorization: 'Bearer ' + token })
    })
}

/** Return true for a successful or already revoked credential. */
async function revoke(device: RunnerAuth): Promise<boolean> {
    if (device.hub !== hubBase(configuration.apiUrl)) return false
    try {
        const response = await request('/api/security/runner', {
            method: 'DELETE', headers: buildHubRequestHeaders({ Authorization: 'Bearer ' + device.runnerToken })
        })
        return response.ok || response.status === 401
    } catch {
        return false
    }
}

async function authorize(
    key: string, machineId: string, prompt: typeof readSecret
): Promise<RunnerAuth | undefined> {
    const { res, data } = await post('/api/auth', { accessToken: key, client: 'runner', machineId })
    if (res.ok && typeof data?.token === 'string' && data.token) return // Legacy or MFA disabled
    if (res.status !== 403 || data?.error !== 'mfa_required' || typeof data.challengeId !== 'string' || !data.challengeId) {
        throw new Error('The Hub rejected the access key. Check the Hub URL and key.')
    }
    const code = await prompt('6-digit phone authenticator code: ')
    if (!/^\d{6}$/.test(code)) throw new Error('Enter the six digits shown in your authenticator.')
    const verified = await post('/api/auth/mfa/verify', {
        challengeId: data.challengeId, code, deviceName: (process.env.HAPI_HOSTNAME || hostname()).slice(0, 80), machineId
    })
    const { runnerToken, deviceId } = verified.data ?? {}
    if (!verified.res.ok || typeof runnerToken !== 'string' || !runnerToken.startsWith('hr_') ||
        typeof deviceId !== 'string' || !deviceId) {
        throw new Error('Runner verification failed. Check your authenticator and run hapi auth login again.')
    }
    return { hub: hubBase(configuration.apiUrl), machineId, keyHash: keyHash(key), deviceId, runnerToken }
}

function requireClientProfile(settings: Settings): void {
    if ('cliApiTokenVerifier' in settings) {
        throw new Error('This is a hash-only Hub profile. Set a separate HAPI_HOME for your CLI before running hapi auth login.')
    }
}

function unchanged(a: Settings, b: Settings) {
    return a.machineId === b.machineId && a.cliApiToken === b.cliApiToken &&
        a.runnerAuth?.runnerToken === b.runnerAuth?.runnerToken && a.apiUrl === b.apiUrl && a.serverUrl === b.serverUrl
}

/** Keep the old profile intact until authentication finishes. Do not hold a
 * settings lock during interactive prompts or network round trips. */
export async function loginRunner(key?: string, prompt = readSecret): Promise<void> {
    const before = await readSettings()
    requireClientProfile(before)
    const saved = process.env.CLI_API_TOKEN || before.cliApiToken
    const canReuse = saved && (!before.runnerAuth || before.runnerAuth.hub === hubBase(configuration.apiUrl))
    const value = (key ?? (await prompt('Enter CLI_API_TOKEN' + (canReuse ? ' (Enter to reuse configured key)' : '') + ': ')
        || (canReuse ? saved : ''))).trim()
    if (!value) throw new Error('Token cannot be empty')
    if (process.env.CLI_API_TOKEN && process.env.CLI_API_TOKEN.trim() !== value) {
        throw new Error('Unset CLI_API_TOKEN before signing in with a different key.')
    }
    const previous = savedRunnerAuth(before, value, configuration.apiUrl)
    if (previous) {
        const response = await checkCredential(previous.runnerToken)
        if (response.ok) {
            selectRunnerAuth(before, value)
            configuration._setCliApiToken(value)
            return
        }
        if (![401, 403].includes(response.status)) throw new Error('Could not confirm existing Runner authorization.')
    }
    const machineId = before.machineId || randomUUID()
    const device = await authorize(value, machineId, prompt)
    try {
        const after = await updateSettings(current => {
            requireClientProfile(current) // Hub may have migrated while the user entered the code.
            if (!unchanged(before, current)) throw new Error('Saved credentials changed during login. Retry hapi auth login.')
            return {
                ...current, cliApiToken: value, runnerAuth: device,
                ...(device ? { machineId } : {})
            }
        })
        configuration._setCliApiToken(value)
        selectRunnerAuth(after, value)
    } catch (error) {
        if (device && !await revoke(device)) console.warn('Revoke the newly created Runner device in HAPI security settings.')
        throw error
    }
    if (before.runnerAuth && !previous && !await revoke(before.runnerAuth)) {
        console.warn('Revoke the previous Runner device in HAPI security settings.')
    }
}

export async function logoutRunner(): Promise<void> {
    const before = await readSettings()
    if (before.runnerAuth && !await revoke(before.runnerAuth)) {
        console.warn('Could not revoke Runner authorization on the Hub. Revoke the device in HAPI security settings.')
    }
    await updateSettings(current => {
        if (!unchanged(current, before)) throw new Error('Saved credentials changed during logout. Check hapi auth status.')
        return { ...current, cliApiToken: undefined, runnerAuth: undefined, machineId: undefined, machineIdConfirmedByServer: undefined }
    })
    selectRunnerAuth({}, '')
    configuration._setCliApiToken(process.env.CLI_API_TOKEN || '')
}

/** Called before stopping a live Runner, including detached and upgrade paths. */
export async function preflightRunner(): Promise<void> {
    const response = await checkCredential(getAuthToken())
    if (response.ok) return
    if (response.status === 401 || response.status === 403) {
        const body = await response.json().catch(() => null) as { error?: string } | null
        if (body?.error === 'mfa_enrollment_required') throw new Error(enrollmentHint)
        throw new Error('Runner authorization required or revoked. ' + loginHint)
    }
    throw new Error('Could not verify Runner authorization (HTTP ' + response.status + ').')
}
