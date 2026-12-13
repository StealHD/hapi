import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { I18nProvider } from '@/lib/i18n-context'
import { LoginPrompt } from '@/components/LoginPrompt'
import { ApiClient, ApiError } from '@/api/client'
import { MfaFlow } from './MfaFlow'

const hub = 'https://hub.example'
const verified = { token: 'jwt', user: { id: 4 }, deviceId: 'trusted', expiresAt: 123 }
const finish = vi.fn()
vi.mock('@/lib/trustedDevice', () => ({
    checkDeviceSupport: vi.fn(),
    registerDevice: (_: string, deviceName: string, submit: (args: object) => Promise<unknown>) =>
        submit({ deviceName, publicKey: 'public' })
}))
vi.mock('qrcode', () => ({ default: { toDataURL: async () => 'data:image/png;base64,AA==' } }))

const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const button = (name: string) => screen.getByRole('button', { name })
beforeEach(() => {
    finish.mockReset()
    localStorage.clear()
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('MFA sign-in and enrollment', () => {
    it('does not log in on a correct key alone, and retries only the code on failure', async () => {
        const login = vi.fn()
        const auth = vi.spyOn(ApiClient.prototype, 'authenticate').mockRejectedValue(
            new ApiError('MFA', 403, 'mfa_required', JSON.stringify({ challengeId: 'nonce' })))
        const verify = vi.spyOn(ApiClient.prototype, 'verifyMfa')
            .mockRejectedValueOnce(new ApiError('invalid', 403, 'invalid_code'))
            .mockResolvedValueOnce(verified)
        render(<I18nProvider><LoginPrompt baseUrl={hub} serverUrl={hub} setServerUrl={vi.fn()}
            clearServerUrl={vi.fn()} onLogin={login} onVerified={finish} /></I18nProvider>)
        fireEvent.change(screen.getByPlaceholderText('Access token'), { target: { value: 'private' } })
        fireEvent.click(button('Sign In'))
        await screen.findByLabelText('Authenticator code')
        expect(login).not.toHaveBeenCalled()
        expect(finish).not.toHaveBeenCalled()
        expect(localStorage.getItem('hapi_access_token::' + hub)).toBeNull()
        fill('Device name', 'Phone')
        fill('Authenticator code', '001234')
        fireEvent.click(button('Verify and sign in'))
        expect(await screen.findByRole('alert')).toHaveTextContent('already used')
        expect(verify).toHaveBeenCalledWith('nonce', '001234', { deviceName: 'Phone', publicKey: 'public' })
        expect(finish).not.toHaveBeenCalled()
        fill('Authenticator code', '102345')
        fireEvent.click(button('Verify and sign in'))
        await waitFor(() => expect(finish).toHaveBeenCalledWith(verified))
        expect(auth).toHaveBeenCalledTimes(1)
        expect(login).not.toHaveBeenCalled()
    })

    it('binds and recovers only after a valid new code and explicit confirmation that the recovery codes were saved', async () => {
        const start = vi.spyOn(ApiClient.prototype, 'startMfa').mockResolvedValue({ setupId: 'setup', secret: 'MYSECRET', uri: 'otpauth://totp/account' })
        vi.spyOn(ApiClient.prototype, 'confirmMfa').mockResolvedValue({ confirmationId: 'c', recoveryCodes: ['recovery1', 'recovery2'] })
        const enable = vi.spyOn(ApiClient.prototype, 'enableMfa').mockResolvedValue(verified)
        render(<I18nProvider><MfaFlow baseUrl={hub} rebind cancel={vi.fn()} finish={finish} /></I18nProvider>)
        fill('Access token', 'key')
        fill('Current authenticator code or recovery code', 'recovery')
        fireEvent.click(button('Continue'))
        expect(await screen.findByText('MYSECRET')).toBeInTheDocument()
        expect(start).toHaveBeenCalledWith('key', 'recovery')
        fill('Authenticator code', '000123')
        fireEvent.click(button('Verify'))
        expect(await screen.findByText(/recovery1/)).toBeInTheDocument()
        expect(screen.queryByText('MYSECRET')).not.toBeInTheDocument()
        expect(button('Enable and trust this device')).toBeDisabled()
        expect(enable).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('checkbox'))
        fireEvent.click(button('Enable and trust this device'))
        await waitFor(() => expect(finish).toHaveBeenCalledWith(verified))
        expect(enable).toHaveBeenCalledWith('c', expect.objectContaining({ publicKey: 'public' }))
        expect(localStorage.length).toBe(0)
    })
})
