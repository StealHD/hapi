import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { toSessionSummary, type Session } from '@hapi/protocol'
import { I18nProvider } from '@/lib/i18n-context'
import { ToastProvider } from '@/lib/toast-context'
import { SessionList } from './SessionList'

afterEach(() => {
    cleanup()
    window.localStorage.clear()
})

it('keeps project rows and machine filters stable, but promotes new user input', () => {
    window.localStorage.setItem('hapi-session-list-layout', 'projects')
    // An obsolete stored preference must not prevent the new default behavior.
    window.localStorage.setItem('hapi-fixed-session-order', 'true')
    const sessions = ['A', 'B', 'C'].map((id, index): Session => ({
        id, namespace: 'default', seq: 1, createdAt: index + 1,
        lastUserMessageAt: (index + 1) * 1_000, updatedAt: 10_000,
        active: true, activeAt: 10_000, thinking: true, thinkingAt: 10_000,
        metadata: { path: id === 'A' ? '/a' : '/b', host: 'mac', name: `Order ${id}`, machineId: id === 'A' ? 'm1' : 'm2' },
        metadataVersion: 1, agentState: null, agentStateVersion: 1,
        model: null, modelReasoningEffort: null, effort: null, serviceTier: null
    }))
    const client = new QueryClient()
    const list = (rows: Session[]) => (
        <QueryClientProvider client={client}>
            <ToastProvider>
                <I18nProvider>
                    <SessionList
                        sessions={rows.map(s => toSessionSummary(s))}
                        onSelect={vi.fn()} onNewSession={vi.fn()} onRefresh={vi.fn()}
                        isLoading={false} renderHeader={false} api={null}
                        machineLabelsById={{ m1: 'Machine One', m2: 'Machine Two' }}
                    />
                </I18nProvider>
            </ToastProvider>
        </QueryClientProvider>
    )
    const { rerender } = render(list(sessions))
    const rowOrder = () => screen.getAllByRole('button', { name: /Order [ABC]/ })
        .map(row => row.textContent?.match(/Order [ABC]/)?.[0])
    const machineOrder = () => screen.getAllByRole('button', { name: /^Machine (One|Two)/ })
        .map(button => button.textContent)
    expect(rowOrder()).toEqual(['Order C', 'Order B', 'Order A'])
    const machinesBefore = machineOrder()
    for (let index = 0; index < 6; index++) {
        rerender(list([...sessions].reverse().map(s => ({
            ...s, updatedAt: 20_000 + index * 1_000 + (s.id === 'A' ? 500 : 0)
        }))))
        expect(rowOrder()).toEqual(['Order C', 'Order B', 'Order A'])
        expect(machineOrder()).toEqual(machinesBefore)
    }
    rerender(list(sessions.map(s => s.id === 'A' ? { ...s, lastUserMessageAt: 100_000 } : s)))
    expect(rowOrder()).toEqual(['Order A', 'Order C', 'Order B'])
    expect(machineOrder()).toEqual([...machinesBefore].reverse())
})

function renderSessions(rows: Array<{
    id: string
    path: string
    active: boolean
    lastUserMessageAt: number
    metadata?: Partial<NonNullable<Session['metadata']>>
}>, machineLabelsById?: Record<string, string>) {
    const sessions = rows.map((row): Session => ({
        id: row.id, namespace: 'default', seq: 1, createdAt: 1, lastUserMessageAt: row.lastUserMessageAt, updatedAt: row.lastUserMessageAt,
        active: row.active, activeAt: 1, thinking: false, thinkingAt: 1,
        metadata: { path: row.path, host: 'mac', name: `Row ${row.id}`, machineId: 'm1', ...(row.active ? {} : { lifecycleState: 'archived' }), ...row.metadata },
        metadataVersion: 1, agentState: null, agentStateVersion: 1,
        model: null, modelReasoningEffort: null, effort: null, serviceTier: null
    }))
    render(
        <QueryClientProvider client={new QueryClient()}>
            <ToastProvider>
                <I18nProvider>
                    <SessionList
                        sessions={sessions.map(s => toSessionSummary(s))}
                        onSelect={vi.fn()} onNewSession={vi.fn()} onRefresh={vi.fn()}
                        isLoading={false} renderHeader={Boolean(machineLabelsById)} api={null}
                        machineLabelsById={machineLabelsById}
                    />
                </I18nProvider>
            </ToastProvider>
        </QueryClientProvider>
    )
    return () => screen.queryAllByRole('button', { name: /Row \w+/ }).map(row => row.textContent?.match(/Row ([a-zA-Z]+)/)?.[1])
}

const MIXED_ROWS = [
    { id: 'archivedNew', path: '/a', active: false, lastUserMessageAt: 9_000 },
    { id: 'liveOld', path: '/a', active: true, lastUserMessageAt: 1_000 },
    { id: 'archivedOther', path: '/b', active: false, lastUserMessageAt: 5_000 }
]

const checkout = {
    id: 'checkout', path: '/Users/me/.codex/worktrees/a1b2/temporary-project', active: true, lastUserMessageAt: 5_000,
    metadata: { flavor: 'codex', codexDesktop: { home: 'a'.repeat(64), createdAt: 1, updatedAt: 5_000 } }
}

it('hides an entire Codex checkout group across sorts and lets the user reveal and reset it', () => {
    window.localStorage.setItem('hapi-session-list-sort', 'codex')
    const rowOrder = renderSessions([checkout, MIXED_ROWS[1]!])
    expect(rowOrder()).toEqual(['liveOld'])
    expect(screen.queryByText('temporary-project')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Sort and filter' }))
    expect(screen.getByRole('menuitemradio', { name: 'Follow Codex' })).toHaveAttribute('aria-checked', 'true')
    const toggle = screen.getByRole('menuitemcheckbox', { name: 'Show Codex worktrees' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Last message' }))
    expect(rowOrder()).toEqual(['liveOld'])
    fireEvent.click(toggle)
    expect(rowOrder()).toEqual(['checkout', 'liveOld'])
    expect(screen.getByText('temporary-project')).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reset to default' }))
    expect(rowOrder()).toEqual(['liveOld'])
    expect(screen.queryByRole('menuitem', { name: 'Reset to default' })).toBeNull()
    expect(screen.getByRole('menuitemradio', { name: 'Follow Codex' })).toHaveAttribute('aria-checked', 'true')
    expect(localStorage.getItem('hapi-session-list-show-codex-worktrees')).toBeNull()
})

it('offers a way back when all sessions are in Codex worktrees', () => {
    const rowOrder = renderSessions([checkout])
    expect(rowOrder()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Show Codex worktrees' }))
    expect(rowOrder()).toEqual(['checkout'])
})

it('defaults to last user activity across projects, regardless of whether a session is active', () => {
    const rowOrder = renderSessions(MIXED_ROWS)
    expect(rowOrder()).toEqual(['archivedNew', 'archivedOther', 'liveOld'])
})

it('groups recent rows by machine ID before pagination and keeps sessions with missing machine metadata', () => {
    localStorage.setItem('hapi-session-list-activity-grouping', 'machine')
    renderSessions([
        ...Array.from({ length: 101 }, (_, index) => ({
            id: `large-${index}`, path: '/same', active: false, lastUserMessageAt: 1000 - index
        })),
        { id: 'second', path: '/same', active: false, lastUserMessageAt: 10, metadata: { machineId: 'm2' } },
        { id: 'unknown', path: '/same', active: false, lastUserMessageAt: 1, metadata: { machineId: undefined } },
    ], { m1: 'Workstation', m2: 'Workstation' })
    const headers = screen.getAllByRole('button', { name: /^Workstation 1 project · \d+ sessions?$/ })
    expect(headers).toHaveLength(2)
    expect(headers[0]).toHaveAccessibleName('Workstation 1 project · 101 sessions')
    const unknown = screen.getByRole('button', { name: 'Unknown host 1 project · 1 session' })
    const large = headers[0]!.closest('[data-activity-machine-id]')!.querySelector<HTMLElement>('[data-activity-project="/same"]')!
    expect(large.querySelector('button')).toHaveAttribute('aria-expanded', 'true')
    expect(within(large).getByText('101')).toBeInTheDocument()
    for (const [host, title] of [[headers[1]!, 'Row second'], [unknown, 'Row unknown']] as const) {
        const project = host.closest('[data-activity-machine-id]')!.querySelector<HTMLElement>('[data-activity-project="/same"]')!
        const button = project.querySelector('button')!
        expect(button).toHaveAttribute('aria-expanded', 'false')
        expect(button).toHaveTextContent(title)
        fireEvent.click(button)
        expect(within(project).getByText(title).closest('[data-session-row-id]')).toBeInTheDocument()
    }
    expect(screen.queryByText('Row large-100')).toBeNull()
    fireEvent.click(within(large).getByText(/Show more sessions/))
    expect(within(large).getByText('Row large-100')).toBeInTheDocument()
    fireEvent.click(headers[0]!)
    expect(headers[0]).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Row large-0')).toBeNull()
    expect(screen.getByText('Row second')).toBeInTheDocument()
})

it('uses the shortest distinct project labels per host and sorts projects by their most recent row', () => {
    localStorage.setItem('hapi-session-list-activity-grouping', 'machine')
    renderSessions([
        { id: 'old', path: '/Users/dev/work/hapi', active: true, lastUserMessageAt: 10 },
        { id: 'middle', path: '/Users/dev/oss/hapi', active: true, lastUserMessageAt: 20 },
        { id: 'recent', path: '/Users/dev/work/hapi', active: true, lastUserMessageAt: 30 },
        { id: 'remote', path: '/Users/dev/work/hapi', active: true, lastUserMessageAt: 5, metadata: { machineId: 'm2' } },
    ], { m1: 'Mac', m2: 'Linux' })
    const titles = Array.from(document.querySelectorAll('[data-activity-project]'), project => project.querySelector('button')!)
    expect(titles).toHaveLength(3)
    expect(within(titles[0]!).getByText('work/hapi')).toBeInTheDocument()
    expect(within(titles[0]!).getByText('2')).toBeInTheDocument()
    expect(within(titles[1]!).getByText('oss/hapi')).toBeInTheDocument()
    expect(within(titles[2]!).getByText('hapi')).toBeInTheDocument()
})

it('switches the recent list with one click without clearing the active status filter', async () => {
    localStorage.setItem('hapi-session-list-status', 'active')
    renderSessions(MIXED_ROWS, { m1: 'Workstation' })
    const view = screen.getByRole('button', { name: 'Activity view' })
    expect(view).toHaveAttribute('aria-pressed', 'false')
    fireEvent.click(view)
    expect(view).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('button', { name: 'Workstation 1 project · 1 session' })).toBeInTheDocument()
    expect(screen.getByText('Row liveOld')).toBeInTheDocument()
    expect(screen.queryByText('Row archivedNew')).toBeNull()
    fireEvent.click(view)
    expect(view).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: 'Workstation 1 project · 1 session' })).toBeNull()
    expect(screen.getByText('Row liveOld')).toBeInTheDocument()
    expect(screen.queryByText('Row archivedNew')).toBeNull()
})

it('shows archived sessions expanded when filtering to archived only', () => {
    window.localStorage.setItem('hapi-session-list-status', 'archived')
    const rowOrder = renderSessions(MIXED_ROWS)
    expect(rowOrder()).toEqual(['archivedNew', 'archivedOther'])
})

it('finds archived worktrees and missing desktop rows even with Follow Codex enabled', () => {
    localStorage.setItem('hapi-session-list-status', 'archived')
    localStorage.setItem('hapi-session-list-sort', 'codex')
    const rowOrder = renderSessions([
        { ...checkout, active: false },
        { id: 'missing', path: '/ordinary', active: false, lastUserMessageAt: 5100,
            metadata: { flavor: 'codex', codexDesktop: { ...checkout.metadata.codexDesktop, missing: true } } },
        { id: 'offline', path: '/ordinary', active: false, lastUserMessageAt: 5200, metadata: { lifecycleState: 'running' } },
        MIXED_ROWS[1]!,
    ])
    expect(rowOrder().sort()).toEqual(['checkout', 'missing'])
})

it('keeps the default project order for equally relevant search results', () => {
    window.localStorage.setItem('hapi-session-list-layout', 'projects')
    window.localStorage.setItem('hapi-session-list-sort', 'created')
    const rowOrder = renderSessions([
        { id: 'archivedNewer', path: '/x', active: false, lastUserMessageAt: 9_000 },
        { id: 'liveOlder', path: '/y', active: true, lastUserMessageAt: 1_000 }
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Search sessions (title, path, Agent, machine name, ID, and more)' }))
    fireEvent.change(screen.getByPlaceholderText('Search title/path/Agent/machine/ID…'), { target: { value: 'Row' } })
    expect(rowOrder()).toEqual(['archivedNewer', 'liveOlder'])
})
