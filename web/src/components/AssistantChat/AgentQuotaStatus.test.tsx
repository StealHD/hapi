import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentQuotaBucket, AgentQuotasResponse } from '@hapi/protocol/apiTypes'
import { I18nProvider } from '@/lib/i18n-context'
import {
    AgentQuotaStatus,
    formatLongCountdown,
    selectComposerQuotaBuckets
} from './AgentQuotaStatus'

const getMachineAgentQuotasMock = vi.fn<(machineId: string) => Promise<AgentQuotasResponse>>()

vi.mock('@/lib/app-context', () => ({
    useAppContext: () => ({
        api: { getMachineAgentQuotas: getMachineAgentQuotasMock },
        token: 't',
        baseUrl: 'http://localhost'
    })
}))

function bucket(overrides: Partial<AgentQuotaBucket> & Pick<AgentQuotaBucket, 'id'>): AgentQuotaBucket {
    return {
        label: overrides.id,
        group: null,
        window: null,
        usedPercent: 0,
        remainingPercent: 100,
        resetsAt: null,
        ...overrides
    }
}

const response: AgentQuotasResponse = {
    fetchedAt: 0,
    accounts: [
        {
            agent: 'claude',
            available: true,
            status: 'ok',
            buckets: [
                bucket({ id: 'claude-seven_day', label: 'Weekly (7d)', window: 'weekly', usedPercent: 40.4, remainingPercent: 59.6 }),
                bucket({ id: 'claude-five_hour', label: '5h window', window: '5h', usedPercent: 12, remainingPercent: 88 }),
                bucket({ id: 'claude-seven_day_opus', window: 'seven_day_opus', usedPercent: 99, remainingPercent: 1 })
            ],
            updatedAt: 0
        },
        {
            agent: 'codex',
            available: true,
            status: 'ok',
            buckets: [
                bucket({ id: 'gpt-primary', group: 'GPT-5 Pro', window: '5h', usedPercent: 70, remainingPercent: 30 }),
                bucket({ id: 'codex-primary', label: 'Weekly (7d)', window: 'weekly', usedPercent: 21, remainingPercent: 79 })
            ],
            updatedAt: 0
        },
        { agent: 'agy', available: false, status: 'unavailable', buckets: [], updatedAt: 0 }
    ]
}

describe('selectComposerQuotaBuckets', () => {
    it('picks the ungrouped 5h then weekly windows of the session agent', () => {
        expect(selectComposerQuotaBuckets(response, 'claude').map((b) => b.id))
            .toEqual(['claude-five_hour', 'claude-seven_day'])
        expect(selectComposerQuotaBuckets(response, 'codex').map((b) => b.id))
            .toEqual(['codex-primary'])
    })

    it('shows partial Codex limits but does not show unauthenticated or other providers’ errors', () => {
        const failed: AgentQuotasResponse = {
            ...response, accounts: response.accounts.map(account => ({ ...account, status: 'error' }))
        }
        expect(selectComposerQuotaBuckets(failed, 'codex').map(b => b.id)).toEqual(['codex-primary'])
        expect(selectComposerQuotaBuckets(failed, 'claude')).toEqual([])
        expect(selectComposerQuotaBuckets({
            ...response, accounts: response.accounts.map(account => ({ ...account, status: 'unauthenticated' }))
        }, 'codex')).toEqual([])
    })

    it('returns nothing for unavailable or missing agents', () => {
        expect(selectComposerQuotaBuckets(response, 'agy')).toEqual([])
        expect(selectComposerQuotaBuckets(response, 'pi')).toEqual([])
        expect(selectComposerQuotaBuckets(response, null)).toEqual([])
        expect(selectComposerQuotaBuckets(undefined, 'claude')).toEqual([])
    })
})

describe('quota countdown formatting', () => {
    const minute = 60_000
    const hour = 60 * minute
    const day = 24 * hour

    it('keeps the two most significant units and drops a zero tail', () => {
        expect(formatLongCountdown(2 * day + 14 * hour + 5 * minute, 'en')).toBe('2 days 14 hours')
        expect(formatLongCountdown(2 * hour + 13 * minute, 'en')).toBe('2 hours 13 minutes')
        expect(formatLongCountdown(3 * hour, 'en')).toBe('3 hours')
        expect(formatLongCountdown(10_000, 'en')).toBe('1 minute')
    })

    it('spells units out per locale', () => {
        expect(formatLongCountdown(2 * day + 14 * hour, 'zh-CN')).toBe('2天14小时')
        expect(formatLongCountdown(35 * minute, 'zh-CN')).toBe('35分钟')
        expect(formatLongCountdown(2 * day + 14 * hour, 'en')).toBe('2 days 14 hours')
        expect(formatLongCountdown(1 * hour + 1 * minute, 'en')).toBe('1 hour 1 minute')
    })
})

describe('AgentQuotaStatus', () => {
    afterEach(() => {
        cleanup()
        getMachineAgentQuotasMock.mockReset()
    })

    function renderStatus(agentFlavor: string, queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }), summary = false) {
        return render(
            <QueryClientProvider client={queryClient}>
                <I18nProvider>
                    <AgentQuotaStatus machineId="machine-1" agentFlavor={agentFlavor} summary={summary}>Online</AgentQuotaStatus>
                </I18nProvider>
            </QueryClientProvider>
        )
    }

    it('preloads once, shares a machine response and does not invent a second window', async () => {
        const client = new QueryClient()
        getMachineAgentQuotasMock.mockResolvedValue(response)
        const first = renderStatus('claude', client, true)
        const ring = await screen.findByRole('img', { name: /5h remaining 88%.*Weekly remaining 60%/ })
        const radius = (window: string) => Number(ring.querySelector('[data-window="' + window + '"] circle')?.getAttribute('r'))
        expect(radius('5h')).toBeLessThan(radius('weekly'))
        expect(ring.querySelector('[data-window="5h"] [pathLength]')).toHaveAttribute('stroke-dasharray', '88 100')
        fireEvent.click(screen.getByRole('button', { name: /Online/ }))
        expect(await screen.findByText('5h · inner')).toBeVisible()
        expect(screen.getByText('Weekly · outer')).toBeVisible()
        first.unmount()
        renderStatus('codex', client, true)
        const weekly = await screen.findByRole('img', { name: 'Weekly remaining 79%' })
        expect(weekly.querySelectorAll('g')).toHaveLength(1)
        expect(weekly.querySelector('circle')).toHaveAttribute('r', '10')
        expect(getMachineAgentQuotasMock).toHaveBeenCalledTimes(1)
    })

    it('keeps a real zero distinct from a missing or failed report', async () => {
        getMachineAgentQuotasMock.mockResolvedValueOnce({
            fetchedAt: 1, accounts: [{ ...response.accounts[1]!, status: 'error',
                buckets: [bucket({ id: 'only', window: '5h', remainingPercent: 0, usedPercent: 100 })] }]
        }).mockRejectedValueOnce(new Error('offline'))
        renderStatus('codex', new QueryClient(), true)
        const ring = await screen.findByRole('img', { name: '5h remaining 0%' })
        expect(ring.querySelector('g')).toHaveClass('text-red-500')
        fireEvent.click(screen.getByRole('button', { name: /Online/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'Refresh quotas' }))
        expect(await screen.findByText('Quota unavailable')).toBeVisible()
        expect(ring.querySelector('g')).toBeNull()
    })

    it('skips background probes and shares a pending request with the open popover', async () => {
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        try {
            let finish!: (response: AgentQuotasResponse) => void
            getMachineAgentQuotasMock.mockReturnValue(new Promise(resolve => { finish = resolve }))
            renderStatus('codex', new QueryClient(), true)
            expect(getMachineAgentQuotasMock).not.toHaveBeenCalled()
            visibility.mockReturnValue('visible')
            act(() => { document.dispatchEvent(new Event('visibilitychange')) })
            fireEvent.click(screen.getByRole('button', { name: /Online/ }))
            expect(getMachineAgentQuotasMock).toHaveBeenCalledTimes(1)
            await act(async () => { finish(response) })
            expect(await screen.findByText('79% remaining (21% used)')).toBeVisible()
            expect(getMachineAgentQuotasMock).toHaveBeenCalledTimes(1)
        } finally {
            visibility.mockRestore()
        }
    })

    it('loads on demand, shows only matching windows, and refreshes on request', async () => {
        const now = Date.now()
        const account = response.accounts[0]!
        getMachineAgentQuotasMock.mockResolvedValue({
            fetchedAt: now,
            accounts: [{ ...account, accountLabel: 'secret@example.com', buckets: account.buckets.map(b => ({
                ...b, resetsAt: now + 35 * 60_000 + 10_000
            })) }, response.accounts[1]!]
        })
        renderStatus('claude')
        expect(getMachineAgentQuotasMock).not.toHaveBeenCalled()
        fireEvent.click(screen.getByRole('button', { name: 'Online' }))
        expect(await screen.findByText('88% remaining (12% used)')).toBeTruthy()
        expect(screen.getByText('60% remaining (40% used)')).toBeTruthy()
        expect(screen.getAllByText(/Resets in 36 minutes/)).toHaveLength(2)
        expect(screen.getByText(/Updated /)).toBeTruthy()
        expect(screen.queryByText(/secret@example.com|79% remaining|99% used/)).toBeNull()
        expect(getMachineAgentQuotasMock).toHaveBeenCalledWith('machine-1', false)
        fireEvent.click(screen.getByRole('button', { name: 'Refresh quotas' }))
        await vi.waitFor(() => expect(getMachineAgentQuotasMock).toHaveBeenCalledWith('machine-1', true))
    })

    it('hides stale numbers when refresh fails and keeps the trigger available', async () => {
        getMachineAgentQuotasMock.mockResolvedValueOnce(response).mockRejectedValueOnce(new Error('Runner offline'))
        renderStatus('claude')
        fireEvent.click(screen.getByRole('button', { name: 'Online' }))
        expect(await screen.findByText('88% remaining (12% used)')).toBeTruthy()
        fireEvent.click(screen.getByRole('button', { name: 'Refresh quotas' }))
        expect(await screen.findByText('Quota unavailable')).toBeTruthy()
        expect(screen.queryByText(/remaining/)).toBeNull()
        expect(screen.getByRole('button', { name: 'Online' })).toBeTruthy()
    })

    it('explains missing data without falling back to another account', async () => {
        getMachineAgentQuotasMock.mockResolvedValue(response)
        renderStatus('agy')
        fireEvent.click(screen.getByRole('button', { name: 'Online' }))
        expect(await screen.findByText('No quota data for this tool')).toBeTruthy()
        expect(screen.queryByText(/remaining/)).toBeNull()
    })
})
