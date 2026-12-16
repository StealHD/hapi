import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@/types/api'
import type { ApiClient } from '@/api/client'
import { I18nProvider } from '@/lib/i18n-context'
import { ToastProvider, useToast } from '@/lib/toast-context'
import { resolveSessionHeaderMachineLabel, SessionHeader } from './SessionHeader'

afterEach(() => {
    cleanup()
    localStorage.clear()
})

function ToastMessages() {
    const { toasts } = useToast()
    return <>{toasts.map((toast) => <div key={toast.id}>{toast.title}: {toast.body}</div>)}</>
}

function baseSession(overrides: Partial<Session> = {}): Session {
    return {
        id: 'session-1',
        namespace: 'default',
        seq: 0,
        createdAt: 0,
        updatedAt: 0,
        active: true,
        activeAt: 0,
        metadata: { flavor: 'codex', path: '/repo', host: 'machine' },
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        model: null,
        modelReasoningEffort: null,
        effort: null,
        serviceTier: null,
        ...overrides
    }
}

function renderHeader(session: Session, extra?: { serviceTier?: string | null; titleSuggestionAvailable?: boolean }) {
    return render(
        <QueryClientProvider client={new QueryClient()}>
            <ToastProvider>
                <I18nProvider>
                    <SessionHeader
                        session={session}
                        serviceTier={extra?.serviceTier}
                        titleSuggestionAvailable={extra?.titleSuggestionAvailable}
                        onBack={vi.fn()}
                        api={null}
                    />
                </I18nProvider>
            </ToastProvider>
        </QueryClientProvider>
    )
}

function renderHeaderWithApi(session: Session, api: ApiClient) {
    return render(
        <QueryClientProvider client={new QueryClient()}>
            <ToastProvider>
                <I18nProvider>
                    <SessionHeader session={session} onBack={vi.fn()} api={api} />
                </I18nProvider>
            </ToastProvider>
        </QueryClientProvider>
    )
}

describe('resolveSessionHeaderMachineLabel', () => {
    it('prefers cached/display labels, then host, then short machine id', () => {
        expect(resolveSessionHeaderMachineLabel(
            baseSession({ metadata: { flavor: 'cursor', path: '/r', host: 'host.local', machineId: 'abc123456789' } }),
            { abc123456789: 'Workstation' }
        )).toBe('Workstation')

        expect(resolveSessionHeaderMachineLabel(
            baseSession({ metadata: { flavor: 'cursor', path: '/r', host: 'host.local', machineId: 'abc123456789' } }),
            {}
        )).toBe('host.local')

        expect(resolveSessionHeaderMachineLabel(
            baseSession({ metadata: { flavor: 'cursor', path: '/r', host: '', machineId: 'abc123456789' } }),
            {}
        )).toBe('abc12345')

        expect(resolveSessionHeaderMachineLabel(
            baseSession({ metadata: { flavor: 'cursor', path: '/r', host: '' } }),
            {}
        )).toBeNull()
    })
})

describe('SessionHeader', () => {
    it('offers Unarchive instead of trying to start an archived Mac thread', async () => {
        const unarchiveSession = vi.fn().mockResolvedValue(undefined)
        const reopenSession = vi.fn()
        renderHeaderWithApi(baseSession({
            active: false, metadata: {
                path: '/repo', host: 'Mac', flavor: 'codex', lifecycleState: 'archived', codexSessionId: 'native',
                codexDesktop: { home: 'a'.repeat(64), createdAt: 1, updatedAt: 2 },
            }
        }), {
            unarchiveSession, reopenSession, getMachines: vi.fn().mockResolvedValue({ machines: [] }),
            getScratchlist: vi.fn().mockResolvedValue({ entries: [] }),
        } as unknown as ApiClient)
        fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
        expect(screen.queryByRole('menuitem', { name: 'Reopen' })).toBeNull()
        fireEvent.click(screen.getByRole('menuitem', { name: 'Unarchive' }))
        await waitFor(() => expect(unarchiveSession).toHaveBeenCalledExactlyOnceWith('session-1'))
        expect(reopenSession).not.toHaveBeenCalled()
    })

    it('moves view options into More and keeps Files reachable on narrow screens', () => {
        const original = window.matchMedia
        const media = vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
            ...original.call(window, query),
            matches: query === '(max-width: 640px)',
            addEventListener: vi.fn(), removeEventListener: vi.fn(),
        }))
        const onToggleOutline = vi.fn()
        try {
            render(
                <QueryClientProvider client={new QueryClient()}>
                    <ToastProvider>
                        <I18nProvider>
                            <SessionHeader session={baseSession()} onBack={vi.fn()} api={null}
                                onToggleFiles={vi.fn()} onToggleConciseView={vi.fn()} conciseViewActive
                                onToggleOutline={onToggleOutline} />
                        </I18nProvider>
                    </ToastProvider>
                </QueryClientProvider>
            )
            expect(screen.getByRole('button', { name: 'Files' })).toBeVisible()
            expect(screen.queryByRole('button', { name: 'Conversation outline' })).toBeNull()
            fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
            expect(screen.getByRole('menuitemcheckbox', { name: 'Concise view' })).toHaveAttribute('aria-checked', 'true')
            fireEvent.click(screen.getByRole('menuitem', { name: 'Conversation outline' }))
            expect(onToggleOutline).toHaveBeenCalledOnce()
            expect(screen.queryByRole('menu')).toBeNull()
        } finally {
            media.mockRestore()
        }
    })

    it('does not offer manual Codex sync while the HAPI session is active', () => {
        const api = {
            getMachines: vi.fn().mockResolvedValue({ machines: [] }),
            getScratchlist: vi.fn().mockResolvedValue({ entries: [] }),
            syncCodexSession: vi.fn()
        } as unknown as ApiClient

        renderHeaderWithApi(baseSession({
            active: true,
            metadata: { flavor: 'codex', path: '/repo', host: 'machine', codexSessionId: 'codex-thread-1' }
        }), api)

        fireEvent.click(screen.getByRole('button', { name: /More/ }))
        expect(screen.queryByRole('menuitem', { name: /Sync Codex/ })).toBeNull()
    })

    it('keeps manual Codex sync available for an inactive imported thread', () => {
        const api = {
            getMachines: vi.fn().mockResolvedValue({ machines: [] }),
            getScratchlist: vi.fn().mockResolvedValue({ entries: [] }),
            syncCodexSession: vi.fn()
        } as unknown as ApiClient

        renderHeaderWithApi(baseSession({
            active: false,
            metadata: { flavor: 'codex', path: '/repo', host: 'machine', codexSessionId: 'codex-thread-1' }
        }), api)

        fireEvent.click(screen.getByRole('button', { name: /More/ }))
        expect(screen.getByRole('menuitem', { name: /Sync session/ })).toBeInTheDocument()
    })

    it('hides title generation when the Hub does not advertise the capability', () => {
        const api = {
            getMachines: vi.fn().mockResolvedValue({ machines: [] }),
            getScratchlist: vi.fn().mockResolvedValue({ entries: [] })
        } as unknown as ApiClient

        render(
            <QueryClientProvider client={new QueryClient()}>
                <ToastProvider>
                    <I18nProvider>
                        <SessionHeader
                            session={baseSession()}
                            onBack={vi.fn()}
                            api={api}
                            titleSuggestionAvailable={false}
                        />
                    </I18nProvider>
                </ToastProvider>
            </QueryClientProvider>
        )

        fireEvent.click(screen.getByTitle('More actions'))
        fireEvent.click(screen.getByRole('menuitem', { name: /Rename/ }))

        expect(screen.queryByRole('button', { name: 'Generate' })).not.toBeInTheDocument()
    })

    it('manually syncs an inactive Pi session through its owning machine', async () => {
        const importPiSessions = vi.fn().mockResolvedValue({
            success: true,
            results: [{ piSessionId: 'pi-native-1', hapiSessionId: 'session-1', action: 'updated', appended: 2 }]
        })
        const api = {
            getMachines: vi.fn().mockResolvedValue({ machines: [] }),
            importPiSessions
        } as unknown as import('@/api/client').ApiClient
        const queryClient = new QueryClient()
        const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined)
        render(
            <QueryClientProvider client={queryClient}>
                <ToastProvider>
                    <I18nProvider>
                        <SessionHeader
                            session={baseSession({
                                active: false,
                                metadata: {
                                    flavor: 'pi',
                                    path: '/repo',
                                    host: 'machine',
                                    machineId: 'machine-1',
                                    piSessionId: 'pi-native-1'
                                }
                            })}
                            onBack={vi.fn()}
                            api={api}
                        />
                    </I18nProvider>
                </ToastProvider>
            </QueryClientProvider>
        )

        fireEvent.click(screen.getByRole('button', { name: /More/ }))
        fireEvent.click(screen.getByRole('menuitem', { name: /Sync session/ }))

        await waitFor(() => expect(importPiSessions).toHaveBeenCalledWith({
            sessionIds: ['pi-native-1'],
            cwd: '/repo',
            machineId: 'machine-1'
        }))
        expect(invalidateQueries).toHaveBeenCalledTimes(3)
    })

    it('does not offer manual Pi sync while the HAPI session is active', () => {
        const api = {
            getMachines: vi.fn().mockResolvedValue({ machines: [] }),
            importPiSessions: vi.fn()
        } as unknown as import('@/api/client').ApiClient
        render(
            <QueryClientProvider client={new QueryClient()}>
                <ToastProvider>
                    <I18nProvider>
                        <SessionHeader
                            session={baseSession({
                                active: true,
                                metadata: { flavor: 'pi', path: '/repo', host: 'machine', machineId: 'machine-1', piSessionId: 'pi-native-1' }
                            })}
                            onBack={vi.fn()}
                            api={api}
                        />
                    </I18nProvider>
                </ToastProvider>
            </QueryClientProvider>
        )

        fireEvent.click(screen.getByRole('button', { name: /More/ }))
        expect(screen.queryByRole('menuitem', { name: /Sync session/ })).toBeNull()
    })

    it('renders and toggles the agent terminal control', () => {
        const onToggleTerminal = vi.fn()
        render(
            <QueryClientProvider client={new QueryClient()}>
                <ToastProvider>
                    <I18nProvider>
                        <SessionHeader
                            session={baseSession({ metadata: { flavor: 'agy', path: '/repo', host: 'machine' } })}
                            onBack={vi.fn()}
                            onToggleTerminal={onToggleTerminal}
                            terminalActive
                            api={null}
                        />
                    </I18nProvider>
                </ToastProvider>
            </QueryClientProvider>
        )

        const terminal = screen.getByRole('button', { name: 'Terminal' })
        expect(terminal).toHaveAttribute('aria-pressed', 'true')
        terminal.click()
        expect(onToggleTerminal).toHaveBeenCalledOnce()
    })

    it('shows an inherited catalog-default Fast tier', () => {
        renderHeader(baseSession(), { serviceTier: 'priority' })
        expect(screen.getByText('fast')).toBeInTheDocument()
        expect(screen.queryByText('effort default')).not.toBeInTheDocument()
    })

    it('shows Pi ordinary effort as effort metadata', () => {
        renderHeader(baseSession({
            metadata: { flavor: 'pi', path: '/repo', host: 'machine' },
            modelReasoningEffort: null,
            effort: 'max'
        }))

        expect(screen.getByTestId('session-header-reasoning')).toHaveTextContent('effort max')
    })

    it('uses model reasoning effort for Codex and ordinary effort for Claude', () => {
        const { rerender } = renderHeader(baseSession({
            modelReasoningEffort: 'xhigh',
            effort: 'max'
        }))

        expect(screen.getByTestId('session-header-reasoning')).toHaveTextContent('effort xhigh')

        rerender(
            <QueryClientProvider client={new QueryClient()}>
                <ToastProvider>
                    <I18nProvider>
                        <SessionHeader
                            session={baseSession({
                                metadata: { flavor: 'claude', path: '/repo', host: 'machine' },
                                modelReasoningEffort: null,
                                effort: 'max'
                            })}
                            onBack={vi.fn()}
                            api={null}
                        />
                    </I18nProvider>
                </ToastProvider>
            </QueryClientProvider>
        )

        expect(screen.getByTestId('session-header-reasoning')).toHaveTextContent('effort max')
    })

    it('hides Pi reasoning metadata when the header reasoning setting is disabled', () => {
        localStorage.setItem('hapi-session-header-metadata', JSON.stringify({ reasoning: false }))
        renderHeader(baseSession({
            metadata: { flavor: 'pi', path: '/repo', host: 'machine' },
            effort: 'max'
        }))

        expect(screen.queryByTestId('session-header-reasoning')).not.toBeInTheDocument()
    })

    it('uses the full machine directory for the mobile and desktop host dots', async () => {
        const getMachines = vi.fn().mockResolvedValue({ machines: [
            { id: 'other', active: true },
            { id: 'mac', active: false, metadata: { host: 'Build Mac' } }
        ] })
        const { container } = renderHeaderWithApi(baseSession({
            active: true, metadata: { path: '/repo', machineId: 'mac', host: 'mac' }
        }), { getMachines } as unknown as ApiClient)
        await waitFor(() => expect(container.querySelectorAll('[data-machine-presence="offline"]')).toHaveLength(2))
        expect(getMachines).toHaveBeenCalledWith(true)
        expect(screen.getByTestId('session-header-machine')).toHaveTextContent('Build Mac')
        expect(container.querySelector('.chat-header')).not.toHaveTextContent(/online|offline/i)
    })

    it('shows machine label and relative last-active age in the meta row', () => {
        const fiveMinutesAgo = Date.now() - 5 * 60_000
        renderHeader(baseSession({
            activeAt: fiveMinutesAgo,
            updatedAt: fiveMinutesAgo,
            metadata: {
                flavor: 'cursor',
                path: '/home/heavygee/coding/hapi',
                host: 'oos-linux',
                machineId: 'machine-deadbeef'
            }
        }))

        expect(screen.getByTestId('session-header-machine')).toHaveTextContent(/oos-linux/)
        expect(screen.getByTestId('session-header-age')).toHaveTextContent(/5m ago|5分钟前/)
    })

    it('shows the project label from the worktree base path separately from its branch', () => {
        renderHeader(baseSession({
            metadata: {
                flavor: 'cursor',
                path: '/home/user/coding/hapi-worktrees/fix-resume',
                host: 'machine',
                worktree: {
                    basePath: '/home/user/coding/hapi',
                    branch: 'fix/resume',
                    name: 'fix-resume',
                    worktreePath: '/home/user/coding/hapi-worktrees/fix-resume'
                }
            }
        }))

        expect(screen.getByTestId('session-header-project')).toHaveTextContent('project: coding/hapi')
        expect(screen.getByText('worktree: fix/resume')).toBeInTheDocument()
    })

    it('shows only the leaf name on a phone PWA and preserves the full path', () => {
        const previous = Object.getOwnPropertyDescriptor(navigator, 'standalone')
        Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
        try {
            const path = 'D:\\Preview\\在线体验'
            renderHeader(baseSession({ metadata: { name: 'Review changes', flavor: 'codex', path, host: 'machine' } }))
            expect(screen.getByText('在线体验')).toHaveAttribute('title', path)
            expect(screen.getAllByText('codex').some(el => el.classList.contains('sr-only'))).toBe(true)
            expect(screen.getByTestId('session-header-project')).toHaveTextContent('project: Preview/在线体验')
        } finally {
            if (previous) Object.defineProperty(navigator, 'standalone', previous)
            else Reflect.deleteProperty(navigator, 'standalone')
        }
    })

    it('hides the project label when its display setting is disabled', () => {
        localStorage.setItem('hapi-session-header-metadata', JSON.stringify({ project: false }))
        renderHeader(baseSession({ metadata: { flavor: 'cursor', path: '/home/user/coding/hapi', host: 'machine' } }))

        expect(screen.queryByTestId('session-header-project')).not.toBeInTheDocument()
    })

    it('advances relative age on the minute tick without a session prop change', () => {
        vi.useFakeTimers()
        const now = new Date('2026-07-29T16:00:00.000Z')
        vi.setSystemTime(now)

        try {
            renderHeader(baseSession({
                activeAt: now.getTime() - 30_000,
                updatedAt: now.getTime() - 30_000,
                metadata: { flavor: 'cursor', path: '/r', host: 'host.local' }
            }))

            expect(screen.getByTestId('session-header-age')).toHaveTextContent(/just now|刚刚/)

            act(() => {
                vi.advanceTimersByTime(60_000)
            })

            expect(screen.getByTestId('session-header-age')).toHaveTextContent(/1m ago|1分钟前/)
        } finally {
            vi.useRealTimers()
        }
    })

    it('anchors the action menu to the center of the More actions trigger', () => {
        renderHeader(baseSession())

        const moreButton = screen.getByTitle('More actions')
        const getBoundingClientRect = vi.spyOn(moreButton, 'getBoundingClientRect').mockReturnValue({
            bottom: 64,
            height: 32,
            left: 100,
            right: 132,
            top: 32,
            width: 32,
            x: 100,
            y: 32,
            toJSON: () => ({})
        } as DOMRect)

        try {
            fireEvent.click(moreButton)

            expect(screen.getByRole('menu').parentElement).toHaveStyle({ left: '116px' })
        } finally {
            getBoundingClientRect.mockRestore()
        }
    })

    it('toggles pin state from the header action menu', async () => {
        const setSessionPinMode = vi.fn().mockResolvedValue(undefined)
        const api = {
            getScratchlist: vi.fn().mockResolvedValue({ entries: [] }),
            setSessionPinMode
        } as unknown as ApiClient
        const session: Session = {
            id: 'session-pin',
            namespace: 'default',
            seq: 0,
            createdAt: 0,
            updatedAt: 0,
            active: false,
            activeAt: 0,
            metadata: { flavor: 'codex', path: '/repo', host: 'machine' },
            metadataVersion: 0,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            model: null,
            modelReasoningEffort: null,
            effort: null,
            serviceTier: null,
            pinned: false,
            globalPinned: false
        }

        render(
            <QueryClientProvider client={new QueryClient()}>
                <ToastProvider>
                    <I18nProvider>
                        <SessionHeader session={session} onBack={vi.fn()} api={api} />
                    </I18nProvider>
                </ToastProvider>
            </QueryClientProvider>
        )

        fireEvent.click(screen.getByTitle('More actions'))
        fireEvent.click(screen.getByRole('menuitem', { name: 'Pin globally' }))

        await waitFor(() => expect(setSessionPinMode).toHaveBeenCalledWith('session-pin', 'global'))
    })

    it('shows an error toast when toggling the pin fails', async () => {
        const api = {
            getScratchlist: vi.fn().mockResolvedValue({ entries: [] }),
            setSessionPinMode: vi.fn().mockRejectedValue(new Error('Network unavailable'))
        } as unknown as ApiClient

        render(
            <QueryClientProvider client={new QueryClient()}>
                <ToastProvider>
                    <I18nProvider>
                        <SessionHeader session={baseSession({ pinned: false })} onBack={vi.fn()} api={api} />
                        <ToastMessages />
                    </I18nProvider>
                </ToastProvider>
            </QueryClientProvider>
        )

        fireEvent.click(screen.getByTitle('More actions'))
        fireEvent.click(screen.getByRole('menuitem', { name: 'Pin in project' }))

        expect(await screen.findByText('Could not update pin: Network unavailable')).toBeInTheDocument()
    })
})
