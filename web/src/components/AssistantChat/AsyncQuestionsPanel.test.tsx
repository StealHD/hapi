import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError, type ApiClient } from '@/api/client'
import type { AgentState } from '@/types/api'
import { AsyncQuestionsPanel } from './AsyncQuestionsPanel'
import { PermissionControlProvider } from '../ToolCard/PermissionControl'
import { useDesktopQuestionToggle } from './ComposerPanels'

vi.mock('@/hooks/usePlatform', () => ({
    usePlatform: () => ({ haptic: { notification: vi.fn(), selection: vi.fn() } })
}))
vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string) => key })
}))

function question(text: string, createdAt: number, isBlocking: unknown = false) {
    return {
        tool: 'request_user_input', toolCallId: `tool-${text}`, createdAt,
        arguments: { isBlocking, questions: [{ id: 'answer', question: text, options: [] }] }
    }
}

function setup(requests: AgentState['requests']) {
    const approvePermission = vi.fn().mockResolvedValue(undefined)
    const denyPermission = vi.fn().mockResolvedValue(undefined)
    const props = {
        api: { approvePermission, denyPermission } as unknown as ApiClient,
        sessionId: 'session-1', requests, disabled: false, onRefresh: vi.fn()
    }
    return { ...render(<AsyncQuestionsPanel {...props} />), props, approvePermission, denyPermission }
}

function expand() {
    fireEvent.click(screen.getByRole('button', { name: /chat.asyncQuestions.title/ }))
}

describe('AsyncQuestionsPanel', () => {
    it('lists every optional question in time order without requiring transcript messages', () => {
        setup({
            later: question('Later question', 20),
            earlier: question('Earlier question', 10),
            blocking: question('Blocking question', 1, true),
            unknown: { tool: 'request_user_input', arguments: { questions: [] } },
            permission: { tool: 'Bash', arguments: { isBlocking: false } }
        })
        expect(screen.getByRole('button', { name: /chat.asyncQuestions.title/ })).toHaveTextContent('2')
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
        expand()
        expect(screen.getAllByText(/^(Earlier|Later) question$/, { selector: 'summary' }).map((node) => node.textContent))
            .toEqual(['Earlier question', 'Later question'])
        expect(screen.queryByText('Blocking question')).not.toBeInTheDocument()
        fireEvent.click(screen.getByText('Earlier question', { selector: 'summary' }))
        fireEvent.click(screen.getByText('Later question', { selector: 'summary' }))
        expect(screen.getAllByRole('button', { name: 'button.dismiss' })).toHaveLength(2)
    })

    it('preserves drafts across collapse and SSE updates, and answers using the request key', async () => {
        const { props, rerender, approvePermission } = setup({ request: question('Question', 1) })
        expand()
        fireEvent.click(screen.getByText('Question', { selector: 'summary' }))
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My answer' } })
        expand()
        expect(screen.getByRole('button', { name: /chat.asyncQuestions.title/ })).toHaveAttribute('aria-expanded', 'false')
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
        rerender(<AsyncQuestionsPanel {...props} requests={structuredClone(props.requests)} />)
        expand()
        expect(screen.getByRole('textbox')).toHaveValue('My answer')
        fireEvent.click(screen.getByRole('button', { name: 'tool.submit' }))
        await waitFor(() => expect(approvePermission).toHaveBeenCalledExactlyOnceWith('session-1', 'request', {
            answers: { answer: { answers: ['user_note: My answer'] } }
        }))
        expect(props.onRefresh).toHaveBeenCalledOnce()
    })

    it('dismisses one request and follows authoritative updates, including replies elsewhere', async () => {
        const { props, rerender, denyPermission } = setup({ first: question('First', 1), second: question('Second', 2) })
        expand()
        fireEvent.click(screen.getByText('First', { selector: 'summary' }))
        fireEvent.click(within(screen.getByText('First', { selector: 'summary' }).parentElement!).getByRole('button', { name: 'button.dismiss' }))
        await waitFor(() => expect(props.onRefresh).toHaveBeenCalledOnce())
        expect(denyPermission).toHaveBeenCalledExactlyOnceWith('session-1', 'first')
        rerender(<AsyncQuestionsPanel {...props} requests={{ second: question('Second', 2) }} />)
        expect(screen.queryByText('First')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: /chat.asyncQuestions.title/ })).toHaveTextContent('1')
        rerender(<AsyncQuestionsPanel {...props} requests={{}} />)
        expect(screen.queryByRole('region')).not.toBeInTheDocument()
    })

    it('opens, scrolls to, focuses, and highlights a targeted live question', async () => {
        const onTargetConsumed = vi.fn()
        const requests = { first: question('First', 1), second: question('Second', 2) }
        const api = { approvePermission: vi.fn(), denyPermission: vi.fn() } as unknown as ApiClient
        const { container } = render(
            <AsyncQuestionsPanel
                api={api}
                sessionId="session-1"
                requests={requests}
                disabled={false}
                onRefresh={vi.fn()}
                targetRequestId="second"
                targetVersion={1}
                onTargetConsumed={onTargetConsumed}
            />
        )

        await waitFor(() => expect(onTargetConsumed).toHaveBeenCalledOnce())
        expect(screen.getByRole('button', { name: /chat.asyncQuestions.title/ })).toHaveAttribute('aria-expanded', 'true')
        const target = container.querySelector<HTMLDetailsElement>('[data-pending-request-id="second"]')
        expect(target).not.toBeNull()
        expect(target?.open).toBe(true)
        expect(target).toHaveFocus()
        expect(target?.className).toContain('ring-[#FF9500]/40')
    })

    it('expires the live-question highlight after the parent consumes the target', () => {
        vi.useFakeTimers()
        try {
            const api = { approvePermission: vi.fn(), denyPermission: vi.fn() } as unknown as ApiClient
            const requests = { second: question('Second', 2) }
            const onTargetConsumed = vi.fn()
            const props = {
                api,
                sessionId: 'session-1',
                requests,
                disabled: false,
                onRefresh: vi.fn(),
                onTargetConsumed,
            }
            const { container, rerender } = render(
                <AsyncQuestionsPanel {...props} targetRequestId="second" targetVersion={1} />
            )

            act(() => { vi.advanceTimersByTime(0) })
            expect(onTargetConsumed).toHaveBeenCalledOnce()
            rerender(<AsyncQuestionsPanel {...props} targetRequestId={undefined} targetVersion={1} />)

            const target = container.querySelector<HTMLDetailsElement>('[data-pending-request-id="second"]')
            expect(target?.className).toContain('ring-[#FF9500]/40')
            act(() => { vi.advanceTimersByTime(1_799) })
            expect(target?.className).toContain('ring-[#FF9500]/40')
            act(() => { vi.advanceTimersByTime(1) })
            expect(target?.className).not.toContain('ring-[#FF9500]/40')
        } finally {
            vi.useRealTimers()
        }
    })
    it('disables actions for inactive sessions and does not carry answers into another session', () => {
        const { props, rerender } = setup({ request: question('Question', 1) })
        expand()
        fireEvent.click(screen.getByText('Question', { selector: 'summary' }))
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Session one draft' } })
        rerender(<AsyncQuestionsPanel {...props} disabled />)
        expect(screen.getByRole('button', { name: 'tool.submit' })).toBeDisabled()
        expect(screen.getByRole('button', { name: 'button.dismiss' })).toBeDisabled()
        rerender(<AsyncQuestionsPanel {...props} sessionId="session-2" />)
        fireEvent.click(screen.getByText('Question', { selector: 'summary' }))
        expect(screen.getByRole('textbox')).toHaveValue('')
    })

    it.each([null, undefined, {}])('renders nothing with no optional requests (%s)', (requests) => {
        setup(requests)
        expect(screen.queryByRole('region')).not.toBeInTheDocument()
    })
})

describe('desktop question batches', () => {
    const root = (id: string, prompt: string, label: string) => ({
        tool: 'request_user_input', createdAt: 1, desktopAnswer: 'ready' as const, desktopQuestionTurnId: 'turn',
        arguments: { isBlocking: false, questions: [{ id, question: prompt, isOther: true, options: [{ label }] }] }
    })
    // Map insertion order, rather than alphabetic request id order, is native order.
    const first = root('a', 'First?', 'Alpha')
    const second = root('b', 'Second?', 'Beta')
    const requests = { z: first, a: second }
    function batch() {
        const answer = vi.fn().mockResolvedValue({ ok: true, status: 'queued' })
        const deny = vi.fn().mockResolvedValue(undefined)
        const api = { answerDesktopQuestion: answer, denyPermission: deny } as unknown as ApiClient
        const props = { api, sessionId: 'session', onRefresh: vi.fn() }
        const tree = (pending: AgentState['requests'], version: number, targetRequestId?: string, toggleTarget = false) => (
            <PermissionControlProvider {...props} active mode="queue" agentState={{ requests: pending }} agentStateVersion={version}>
                <AsyncQuestionsPanel {...props} requests={pending} disabled={false}
                    targetRequestId={targetRequestId} targetVersion={version} toggleTarget={toggleTarget} />
            </PermissionControlProvider>
        )
        const view = render(tree(requests, 1))
        expand()
        return { ...view, answer, deny, update: (...args: Parameters<typeof tree>) => view.rerender(tree(...args)) }
    }

    it('uses the mounted PWA status button only, falling back to a header when it disappears', () => {
        const props = { api: {} as ApiClient, sessionId: 'session', onRefresh: vi.fn() }
        function Toggle() {
            const toggle = useDesktopQuestionToggle()
            return <button {...toggle}>status</button>
        }
        const tree = (withStatus: boolean, pending: AgentState['requests'] = requests, active = true, compact = true) => (
            <PermissionControlProvider {...props} active={active} mode="queue" compactQuestions={compact} agentState={{ requests: pending }}>
                <AsyncQuestionsPanel {...props} requests={pending} disabled={!active} />
                {withStatus ? <Toggle /> : null}
            </PermissionControlProvider>
        )
        const { rerender } = render(tree(true))
        const toggle = screen.getByRole('button', { name: 'status' })
        expect(toggle).toHaveAttribute('aria-expanded', 'false')
        expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeVisible()
        expect(screen.queryByRole('region')).toBeNull()
        rerender(tree(false))
        expand()
        fireEvent.click(screen.getByRole('radio', { name: 'Alpha' }))
        rerender(tree(true))
        expect(screen.getByRole('button', { name: 'status' })).toHaveAttribute('aria-expanded', 'true')
        expect(screen.queryByRole('button', { name: /chat.asyncQuestions.title/ })).toBeNull()
        expect(screen.getByRole('radio', { name: 'Alpha' })).toHaveAttribute('aria-checked', 'true')
        rerender(tree(true, { ...requests, approval: { tool: 'Bash', arguments: {} } }))
        expect(screen.getByRole('button', { name: /chat.asyncQuestions.title/ })).toBeVisible()
        rerender(tree(true, requests, false))
        expect(screen.getByRole('button', { name: /chat.asyncQuestions.title/ })).toBeVisible()
        rerender(tree(true, requests, true, false))
        expect(screen.getByRole('button', { name: /chat.asyncQuestions.title/ })).toBeVisible()
    })

    it('lets the PWA status toggle open and close a Mac-owned question without granting answer privileges', () => {
        const answerDesktopQuestion = vi.fn()
        const approvePermission = vi.fn()
        const props = {
            api: { answerDesktopQuestion, approvePermission } as unknown as ApiClient,
            sessionId: 'session', onRefresh: vi.fn()
        }
        const pending = { z: { tool: first.tool, arguments: first.arguments, createdAt: first.createdAt } }
        function Toggle() {
            return <button {...useDesktopQuestionToggle()}>status</button>
        }
        const tree = (entries: AgentState['requests']) => (
            <PermissionControlProvider {...props} active mode="queue" compactQuestions agentState={{ requests: entries }}>
                <AsyncQuestionsPanel {...props} requests={entries} disabled={false} />
                <Toggle />
            </PermissionControlProvider>
        )
        const { rerender } = render(tree(pending))
        const toggle = screen.getByRole('button', { name: 'status' })
        expect(toggle).toHaveAttribute('aria-expanded', 'false')
        fireEvent.click(toggle)
        expect(toggle).toHaveAttribute('aria-expanded', 'true')
        expect(screen.getByText('tool.permissionControl.locked')).toBeVisible()
        expect(screen.getByRole('radio', { name: 'Alpha' })).toBeDisabled()
        fireEvent.click(toggle)
        expect(toggle).toHaveAttribute('aria-expanded', 'false')
        expect(screen.queryByRole('region')).toBeNull()
        expect(answerDesktopQuestion).not.toHaveBeenCalled()
        expect(approvePermission).not.toHaveBeenCalled()
        rerender(tree({ z: first }))
        fireEvent.click(toggle)
        expect(screen.getByRole('radio', { name: 'Alpha' })).toBeEnabled()
        fireEvent.click(toggle)
        rerender(tree({ z: { ...first, arguments: { ...first.arguments, isBlocking: true } } }))
        expect(toggle).not.toHaveAttribute('aria-expanded')
        rerender(tree({ z: { tool: 'Bash', arguments: {} } }))
        expect(toggle).not.toHaveAttribute('aria-expanded')
    })

    it('shows one question and preserves selection, note, step and Other until one explicit batch confirmation', async () => {
        const { answer, deny, update } = batch()
        expect(screen.getByText('First?')).toBeVisible()
        expect(screen.queryByText('Second?')).toBeNull()
        expect(screen.queryByRole('button', { name: 'chat.asyncQuestions.confirm' })).toBeNull()
        fireEvent.click(screen.getByRole('radio', { name: 'Alpha' }))
        fireEvent.click(screen.getByRole('button', { name: 'tool.requestUserInput.addNote' }))
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'keep' } })
        fireEvent.click(screen.getByRole('button', { name: 'chat.asyncQuestions.next' }))
        expect(screen.queryByText('First?')).toBeNull()
        fireEvent.click(screen.getByRole('radio', { name: /otherLabel/ }))
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'custom' } })
        expand()
        update(structuredClone(requests), 2)
        expand()
        expect(screen.getByRole('textbox')).toHaveValue('custom')
        fireEvent.click(screen.getByRole('button', { name: 'chat.asyncQuestions.prev' }))
        expect(screen.getByRole('textbox')).toHaveValue('keep')
        expect(screen.getByRole('radio', { name: 'Alpha' })).toHaveAttribute('aria-checked', 'true')
        fireEvent.click(screen.getByRole('button', { name: 'chat.asyncQuestions.next' }))
        expect(answer).not.toHaveBeenCalled()
        const send = screen.getByRole('button', { name: 'chat.asyncQuestions.confirm' })
        fireEvent.click(send)
        fireEvent.click(send)
        await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('session', 'z', {
            turnId: 'turn', answers: { a: { answers: ['Alpha', 'user_note: keep'] },
                b: { answers: ['None of the above', 'user_note: custom'] } }
        }))
        expect(deny).not.toHaveBeenCalled()
        expect(await screen.findByText('tool.permissionControl.queued')).toBeVisible()
        fireEvent.click(screen.getByRole('button', { name: 'chat.asyncQuestions.prev' }))
        expect(screen.getByRole('radio', { name: 'Alpha' })).toBeDisabled()
        expect(screen.getByRole('button', { name: 'button.dismiss' })).toBeDisabled()
    })

    it('opens a targeted sibling, preserves the current step when toggled, and dismisses just that sibling', async () => {
        const { answer, deny, update } = batch()
        update(requests, 2, 'a')
        expect(screen.getByText('Second?')).toBeVisible()
        fireEvent.click(screen.getByRole('radio', { name: 'Beta' }))
        update(requests, 3, 'z', true)
        expect(screen.queryByRole('radio')).toBeNull()
        update(requests, 4, 'z', true)
        expect(screen.getByRole('radio', { name: 'Beta' })).toHaveAttribute('aria-checked', 'true')
        fireEvent.click(screen.getByRole('button', { name: 'button.dismiss' }))
        await waitFor(() => expect(deny).toHaveBeenCalledExactlyOnceWith('session', 'a'))
        update({ z: first }, 5)
        expect(screen.queryByText('Second?')).toBeNull()
        fireEvent.click(screen.getByRole('radio', { name: 'Alpha' }))
        fireEvent.click(screen.getByRole('button', { name: 'chat.asyncQuestions.confirm' }))
        await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('session', 'z', {
            answers: { a: { answers: ['Alpha'] } }
        }))
    })

    it('retains rejected drafts and blocks edits, dismissal and repeat taps during delivery or uncertain receipt', async () => {
        const { answer, deny, update } = batch()
        fireEvent.click(screen.getByRole('radio', { name: 'Alpha' }))
        fireEvent.click(screen.getByRole('button', { name: 'chat.asyncQuestions.next' }))
        fireEvent.click(screen.getByRole('radio', { name: 'Beta' }))
        answer.mockRejectedValueOnce(new ApiError('rejected', 409, 'operation_rejected', '{"error":"retry"}'))
        const send = () => screen.getByRole('button', { name: 'chat.asyncQuestions.confirm' })
        fireEvent.click(send())
        expect(await screen.findByText('retry')).toBeVisible()
        expect(screen.getByRole('radio', { name: 'Beta' })).toHaveAttribute('aria-checked', 'true')
        let fail!: (reason: unknown) => void
        answer.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
        const retry = send()
        for (let n = 0; n < 10; n++) fireEvent.click(retry)
        expect(answer).toHaveBeenCalledTimes(2)
        expect(answer.mock.calls[1]).toEqual(answer.mock.calls[0])
        expect(screen.getByRole('button', { name: 'chat.asyncQuestions.prev' })).toBeDisabled()
        expect(screen.getByRole('radio', { name: 'Beta' })).toBeDisabled()
        expect(screen.getByRole('button', { name: 'button.dismiss' })).toBeDisabled()
        update(requests, 2, 'z')
        expect(screen.getByRole('radio', { name: 'Alpha' })).toBeDisabled()
        fireEvent.click(screen.getByRole('button', { name: 'button.dismiss' }))
        await act(async () => fail(new TypeError('lost connection')))
        expect(await screen.findByText('tool.permissionControl.unconfirmed')).toBeVisible()
        fireEvent.click(screen.getByRole('button', { name: 'chat.asyncQuestions.next' }))
        expect(send()).toBeDisabled()
        fireEvent.click(send())
        expect(answer).toHaveBeenCalledTimes(2)
        expect(deny).not.toHaveBeenCalled()
    })

    it('does not resubmit an already queued member with a newly arrived question', async () => {
        const { update, answer } = batch()
        update({ z: { ...first, desktopAnswer: 'queued' }, a: second }, 3)
        expect(screen.getByRole('radio', { name: 'Alpha' })).toBeDisabled()
        const beta = screen.getByRole('radio', { name: 'Beta' })
        fireEvent.click(beta)
        fireEvent.click(within(beta.closest('[data-pending-request-id]') as HTMLElement)
            .getByRole('button', { name: 'chat.asyncQuestions.confirm' }))
        await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('session', 'a', {
            answers: { b: { answers: ['Beta'] } }
        }))
    })

    it('keeps an independent request on its own path when it lacks a matching turn id', () => {
        const { update } = batch()
        update({ z: first, a: { ...second, desktopQuestionTurnId: undefined } }, 2)
        expect(screen.getAllByRole('button', { name: 'chat.asyncQuestions.confirm' })).toHaveLength(2)
        expect(screen.queryByRole('button', { name: 'chat.asyncQuestions.next' })).toBeNull()
    })
})
