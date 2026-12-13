import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClient } from '@/api/client'
import { AppContextProvider } from '@/lib/app-context'
import { I18nProvider } from '@/lib/i18n-context'
import SettingsSecurityPage from './security'
import SettingsMembersPage from './members'

const baseUrl = 'https://hub.example'
const token = 'x.' + btoa(JSON.stringify({ ns: 'default' })) + '.x'
const api = new ApiClient(token, { baseUrl })
const time = Date.now()

afterEach(() => { vi.restoreAllMocks() })

function show(page: React.ReactElement) {
    const client = new QueryClient()
    return render(<I18nProvider><QueryClientProvider client={client}>
        <AppContextProvider value={{ api, token, baseUrl, trustedDevice: true }}>{page}</AppContextProvider>
    </QueryClientProvider></I18nProvider>)
}

function verify() {
    fireEvent.change(screen.getByLabelText('Authenticator code'), { target: { value: '009912' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
}

describe('security settings', () => {
    it('shows current client and runner trust, verifies before revoking other devices', async () => {
        vi.spyOn(api, 'getSecurity').mockResolvedValue({
            enabled: true, remainingCodes: 10, events: [],
            devices: [
                { id: 'a', name: 'Phone', kind: 'web', current: true, createdAt: time, lastSeenAt: time, expiresAt: time + 5000 },
                { id: 'b', name: 'Mac', kind: 'runner', current: false, createdAt: time, lastSeenAt: time, expiresAt: null }
            ]
        })
        const revoke = vi.spyOn(api, 'revokeDevice').mockResolvedValue({ ok: true })
        show(<SettingsSecurityPage />)
        expect(await screen.findByText('This device')).toBeInTheDocument()
        expect(screen.getByText(/Until revoked/)).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Revoke all other devices' }))
        expect(revoke).not.toHaveBeenCalled()
        verify()
        await waitFor(() => expect(revoke).toHaveBeenCalledWith({ others: true }, '009912'))
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    })

    it('requires owner verification to issue an activation code, and never saves it in localStorage', async () => {
        vi.spyOn(api, 'getMembers').mockResolvedValue({
            users: [{ id: 3, username: 'alice', status: 'active', createdAt: time, lastActiveAt: time, onlineDevices: 1 }]
        })
        const issue = vi.spyOn(api, 'issueActivation').mockResolvedValue({ activationCode: 'private-activation', expiresAt: time + 90_000 })
        show(<SettingsMembersPage />)
        fireEvent.click(await screen.findByRole('button', { name: 'Issue activation code' }))
        expect(issue).not.toHaveBeenCalled()
        verify()
        expect(await screen.findByText('private-activation')).toBeInTheDocument()
        expect(issue).toHaveBeenCalledWith(3, '009912')
        expect(JSON.stringify(localStorage)).not.toContain('private-activation')
    })
})
