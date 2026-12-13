import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthToken } from '@/api/auth'
import { helperAuthBody, keyHash, redactRunnerToken, selectRunnerAuth } from '@/api/runnerCredentials'
import { configuration } from '@/configuration'
import type { Settings } from '@/persistence'
import { initializeToken } from './tokenInit'
import { loginRunner, logoutRunner, preflightRunner } from './runnerLogin'

const state = vi.hoisted(() => ({ settings: {} as Settings }))
vi.mock('@/persistence', () => ({
    readSettings: async () => ({ ...state.settings }),
    updateSettings: async (update: (current: Settings) => Settings) => (state.settings = update(state.settings))
}))

const url = 'https://hub.example'
const key = 'original-account-key'
const device = {
    hub: url, machineId: 'machine', deviceId: 'device', keyHash: keyHash(key), runnerToken: 'hr_private'
}
const challenge = () => Response.json({ error: 'mfa_required', challengeId: 'challenge' }, { status: 403 })
const request = vi.fn<typeof fetch>()

describe('Runner authentication', () => {
    beforeEach(() => {
        vi.stubEnv('CLI_API_TOKEN', undefined)
        vi.stubEnv('HAPI_API_URL', url)
        vi.stubGlobal('fetch', request)
        request.mockReset()
        state.settings = { machineId: device.machineId, cliApiToken: key }
        configuration._setApiUrl(url)
        configuration._setCliApiToken('')
        configuration._setExtraHeaders({ 'X-Proxy': 'fixture' })
    })

    afterEach(() => {
        selectRunnerAuth({}, '')
        vi.unstubAllGlobals()
        vi.unstubAllEnvs()
    })

    it('authorizes a machine once, uses the separate credential after restart and revokes it on logout', async () => {
        request.mockResolvedValueOnce(challenge()).mockResolvedValueOnce(Response.json({
            runnerToken: device.runnerToken, deviceId: device.deviceId
        }))
        const prompt = vi.fn().mockResolvedValueOnce('').mockResolvedValueOnce('012345')
        await loginRunner(undefined, prompt)
        expect(prompt).toHaveBeenCalledTimes(2)
        expect(request.mock.calls.map(([path]) => path)).toEqual([url + '/api/auth', url + '/api/auth/mfa/verify'])
        expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toEqual({ accessToken: key, client: 'runner', machineId: 'machine' })
        expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({
            challengeId: 'challenge', code: '012345', machineId: 'machine', deviceName: expect.any(String)
        })
        expect(state.settings).toEqual({ machineId: 'machine', cliApiToken: key, runnerAuth: device })
        expect(JSON.stringify(state.settings)).not.toContain('012345')
        expect(configuration.cliApiToken).toBe(key)
        expect(getAuthToken()).toBe(device.runnerToken)
        expect(redactRunnerToken('Bearer ' + device.runnerToken)).toBe('Bearer [REDACTED]')
        selectRunnerAuth({}, '')
        configuration._setCliApiToken('')
        await initializeToken()
        expect(getAuthToken()).toBe(device.runnerToken)
        expect(helperAuthBody(url, getAuthToken())).toEqual({ runnerToken: device.runnerToken })
        expect(() => helperAuthBody('https://another.example', getAuthToken())).toThrow('another Hub')
        request.mockResolvedValueOnce(Response.json({})).mockResolvedValueOnce(Response.json({}))
        await preflightRunner()
        expect(request).toHaveBeenNthCalledWith(3, url + '/cli/features', expect.objectContaining({
            redirect: 'error', headers: { 'X-Proxy': 'fixture', Authorization: 'Bearer ' + device.runnerToken }
        }))
        await logoutRunner()
        expect(request).toHaveBeenNthCalledWith(4, url + '/api/security/runner', expect.objectContaining({
            method: 'DELETE', redirect: 'error', headers: { 'X-Proxy': 'fixture', Authorization: 'Bearer ' + device.runnerToken }
        }))
        expect(state.settings.runnerAuth).toBeUndefined()
        expect(state.settings.machineId).toBeUndefined()
        expect(() => getAuthToken()).toThrow('CLI_API_TOKEN')
    })

    it('keeps raw account keys out of hash-only Hub profiles, even if migrated during a login', async () => {
        const hub = { cliApiTokenVerifier: { sha256: 'hash' } }
        state.settings = { machineId: 'machine', ...hub }
        const prompt = vi.fn()
        await expect(loginRunner(undefined, prompt)).rejects.toThrow('separate HAPI_HOME')
        expect(prompt).not.toHaveBeenCalled()
        expect(request).not.toHaveBeenCalled()
        state.settings = { machineId: 'machine' }
        request.mockImplementationOnce(async () => {
            state.settings = { ...state.settings, ...hub }
            return Response.json({ token: 'legacy' })
        })
        await expect(loginRunner(key, prompt)).rejects.toThrow('separate HAPI_HOME')
        expect(state.settings).toEqual({ machineId: 'machine', ...hub })
    })

    it('verifies trust when explicitly signing in again, without reissuing the credential', async () => {
        state.settings.runnerAuth = device
        request.mockResolvedValueOnce(Response.json({}))
        const prompt = vi.fn()
        await loginRunner(key, prompt)
        expect(prompt).not.toHaveBeenCalled()
        expect(request).toHaveBeenCalledOnce()
        expect(state.settings.runnerAuth).toBe(device)
        expect(getAuthToken()).toBe(device.runnerToken)
    })

    it('preserves legacy authorization when the Hub does not require a phone code', async () => {
        state.settings = {}
        request.mockResolvedValueOnce(Response.json({ token: 'unused-web-jwt' }))
        const prompt = vi.fn()
        await loginRunner(key, prompt)
        expect(prompt).not.toHaveBeenCalled()
        expect(state.settings).toEqual({ cliApiToken: key })
        expect(helperAuthBody(url, getAuthToken())).toEqual({ accessToken: key })
    })

    it('does not persist a new machine or overwrite a working profile after a failed code', async () => {
        state.settings = { cliApiToken: 'old' }
        request.mockResolvedValueOnce(challenge()).mockResolvedValueOnce(Response.json({ error: 'invalid_code' }, { status: 403 }))
        await expect(loginRunner(key, async () => '345678')).rejects.toThrow('verification failed')
        expect(state.settings).toEqual({ cliApiToken: 'old' })
        const first = JSON.parse(String(request.mock.calls[0][1]?.body))
        expect(first.machineId).toMatch(/^[a-f\d-]{36}$/)
        expect(JSON.parse(String(request.mock.calls[1][1]?.body)).machineId).toBe(first.machineId)
    })

    it.each([
        ['mfa_enrollment_required', 403, 'Set up your authenticator'],
        ['mfa_required', 403, 'rejected'],
        ['rate_limited', 429, 'Too many']
    ] as const)('fails closed for %s without a usable challenge', async (error, status, message) => {
        request.mockResolvedValueOnce(Response.json({ error }, { status }))
        const prompt = vi.fn()
        await expect(loginRunner(key, prompt)).rejects.toThrow(message)
        expect(prompt).not.toHaveBeenCalled()
        expect(state.settings.runnerAuth).toBeUndefined()
    })

    it('does not fall back to a bare key on rejection, or reuse a device across machines or accounts', async () => {
        state.settings.runnerAuth = device
        await initializeToken()
        request.mockResolvedValueOnce(Response.json({ error: 'Invalid token' }, { status: 401 }))
        await expect(preflightRunner()).rejects.toThrow('hapi auth login')
        expect(request).toHaveBeenCalledOnce()
        state.settings.machineId = 'other-machine'
        await expect(initializeToken()).rejects.toThrow('does not match')
        configuration._setCliApiToken('other-account')
        await initializeToken()
        expect(getAuthToken()).toBe('other-account')
    })
})
