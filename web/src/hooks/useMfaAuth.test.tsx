import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClient, ApiError } from '@/api/client'
import { useAuth } from '@/hooks/useAuth'
import { useAuthSource } from '@/hooks/useAuthSource'
import { deviceStorageKey, refreshDevice } from '@/lib/trustedDevice'

vi.mock('@/lib/trustedDevice', async original => ({
    ...await original<typeof import('@/lib/trustedDevice')>(),
    refreshDevice: vi.fn()
}))

const hub = 'https://hub.example'
const id = 'browser'
const session = { token: 'device-jwt', user: { id: 7 }, deviceId: id, expiresAt: 4000 }
const mfa = new ApiError('login requires verification', 403, 'mfa_required', JSON.stringify({ challengeId: 'prompt' }))

function authFlow(baseUrl: string) {
    const source = useAuthSource(baseUrl)
    const auth = useAuth(source.authSource, baseUrl)
    return { ...source, ...auth }
}

beforeEach(() => {
    vi.mocked(refreshDevice).mockReset()
    localStorage.clear()
})
afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
})

describe('trusted device session lifecycle', () => {
    it('stops at a challenge on upgrade, discards the stale API and uses the verified response without another exchange', async () => {
        localStorage.setItem('hapi_access_token::' + hub, 'legacy-key')
        const exchange = vi.spyOn(ApiClient.prototype, 'authenticate')
            .mockResolvedValueOnce({ token: 'legacy-jwt', user: { id: 7 } })
            .mockRejectedValue(mfa)
        const { result } = renderHook(() => authFlow(hub))
        await waitFor(() => expect(result.current.token).toBe('legacy-jwt'))
        const oldApi = result.current.api
        const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))
        await act(async () => { await expect(oldApi?.getSecurity()).rejects.toThrow() })
        expect(result.current.mfaPrompt).toEqual({ error: 'mfa_required', challengeId: 'prompt' })
        expect(result.current.token).toBeNull()
        expect(result.current.api).toBeNull()
        act(() => {
            window.dispatchEvent(new Event('focus'))
            window.dispatchEvent(new Event('online'))
            result.current.handleSseClosed()
        })
        expect(exchange).toHaveBeenCalledTimes(2)
        act(() => result.current.setDeviceSession(session))
        expect(result.current.api).not.toBe(oldApi)
        expect(result.current.token).toBe(session.token)
        expect(result.current.mfaPrompt).toBeNull()
        expect(refreshDevice).not.toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('signs on cold start, stops when trust expires and never falls back to the key or Passkey', async () => {
        localStorage.setItem(deviceStorageKey(hub), id)
        localStorage.setItem('hapi_access_token::' + hub, 'legacy-key')
        localStorage.setItem('hapi_passkey_session::' + hub, 'old-session')
        const exchange = vi.spyOn(ApiClient.prototype, 'authenticate')
        vi.mocked(refreshDevice).mockRejectedValue(mfa)
        const { result } = renderHook(() => authFlow(hub))
        await waitFor(() => expect(result.current.mfaPrompt?.error).toBe('mfa_required'))
        expect(refreshDevice).toHaveBeenCalledTimes(1)
        expect(exchange).not.toHaveBeenCalled()
        expect(result.current.api).toBeNull()
        act(() => result.current.clearAuth())
        expect(result.current.authSource).toBeNull()
        expect(localStorage.length).toBe(0)
    })

    it('forgets a revoked device without silently falling back to another credential', async () => {
        localStorage.setItem(deviceStorageKey(hub), id)
        vi.mocked(refreshDevice).mockRejectedValue(new ApiError('revoked', 401, 'device_revoked'))
        const exchange = vi.spyOn(ApiClient.prototype, 'authenticate')
        const { result } = renderHook(() => authFlow(hub))
        await waitFor(() => expect(result.current.error).toBeTruthy())
        expect(result.current.api).toBeNull()
        expect(exchange).not.toHaveBeenCalled()
        expect(localStorage.getItem(deviceStorageKey(hub))).toBeNull()
    })

    it('does not send the previous Hub credential to a newly selected Hub', async () => {
        localStorage.setItem('hapi_access_token::' + hub, 'old-key')
        const exchange = vi.spyOn(ApiClient.prototype, 'authenticate').mockRejectedValue(mfa)
        const { rerender, result } = renderHook(authFlow, { initialProps: hub })
        await waitFor(() => expect(result.current.mfaPrompt?.error).toBe('mfa_required'))
        rerender('https://new.example')
        expect(result.current.authSource).toBeNull()
        expect(result.current.mfaPrompt).toBeNull()
        expect(exchange).toHaveBeenCalledTimes(1)
    })
})
