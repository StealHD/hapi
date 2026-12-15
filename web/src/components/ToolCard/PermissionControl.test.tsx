import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError, type ApiClient } from '@/api/client'
import type { ChatToolCall } from '@/chat/types'
import { AsyncQuestionsPanel } from '@/components/AssistantChat/AsyncQuestionsPanel'
import { PermissionControlProvider } from './PermissionControl'
import { PermissionFooter } from './PermissionFooter'
import { RequestUserInputFooter } from './RequestUserInputFooter'

vi.mock('@/hooks/usePlatform', () => ({
    usePlatform: () => ({ haptic: { notification: vi.fn(), selection: vi.fn() } })
}))
vi.mock('@/lib/use-translation', () => ({
    useTranslation: () => ({ t: (key: string) => key })
}))

const sessionId = 'session-1'
const input = { isBlocking: false, questions: [{ id: 'answer', question: 'Your answer', options: [] }] }
const question = { tool: 'request_user_input', toolCallId: 'tool-a', createdAt: 1, arguments: input }

function makeTool(name: string, args: unknown): ChatToolCall {
    return {
        id: 'tool-a', name, input: args, state: 'pending', createdAt: 1,
        startedAt: null, completedAt: null, execStartedAt: null, execCompletedAt: null, description: null,
        permission: { id: 'request-a', status: 'pending' }
    }
}

function setupActions() {
    const checkPermissionControl = vi.fn().mockResolvedValue(undefined)
    const approvePermission = vi.fn().mockResolvedValue(undefined)
    const denyPermission = vi.fn().mockResolvedValue(undefined)
    const onRefresh = vi.fn()
    const api = { checkPermissionControl, approvePermission, denyPermission } as unknown as ApiClient
    return { api, sessionId, checkPermissionControl, approvePermission, denyPermission, onRefresh }
}

describe('permission control in chat', () => {
    it('keeps both question surfaces read-only until an explicit check succeeds and retains the draft on a later lock', async () => {
        const props = setupActions()
        const { checkPermissionControl, approvePermission, denyPermission } = props
        checkPermissionControl.mockRejectedValueOnce(new ApiError('Native error', 409, 'desktop_control_unavailable'))
        approvePermission.mockRejectedValueOnce(new ApiError('Native error', 409, 'desktop_control_unavailable'))

        render(
            <PermissionControlProvider {...props} active mode="queue">
                <div data-testid="inline-question">
                    <RequestUserInputFooter {...props} tool={makeTool(question.tool, input)} disabled={false} onDone={vi.fn()} />
                </div>
                <AsyncQuestionsPanel {...props} requests={{ 'request-a': question }} disabled={false} />
            </PermissionControlProvider>
        )

        fireEvent.click(screen.getByRole('button', { name: /chat.asyncQuestions.title/ }))
        fireEvent.click(screen.getByText('Your answer', { selector: 'summary' }))
        const inline = within(screen.getByTestId('inline-question'))
        const inbox = within(screen.getByRole('region'))
        expect(inline.getByRole('textbox')).toBeDisabled()
        expect(inbox.getByRole('button', { name: 'tool.submit' })).toBeDisabled()
        expect(inbox.getByRole('button', { name: 'button.dismiss' })).toBeDisabled()
        expect(checkPermissionControl).not.toHaveBeenCalled()

        fireEvent.click(inline.getByRole('button', { name: 'tool.permissionControl.recheck' }))
        await waitFor(() => expect(inline.getByText('tool.permissionControl.locked')).toBeVisible())
        expect(checkPermissionControl).toHaveBeenLastCalledWith(sessionId, 'request-a')
        expect(approvePermission).not.toHaveBeenCalled()
        expect(denyPermission).not.toHaveBeenCalled()

        fireEvent.click(inbox.getByRole('button', { name: 'tool.permissionControl.recheck' }))
        await waitFor(() => expect(inline.getByRole('textbox')).toBeEnabled())
        expect(inbox.getByRole('button', { name: 'tool.submit' })).toBeEnabled()
        fireEvent.change(inline.getByRole('textbox'), { target: { value: 'Draft' } })
        fireEvent.click(inline.getByRole('button', { name: 'tool.submit' }))
        await waitFor(() => expect(inline.getByText('tool.permissionControl.locked')).toBeVisible())
        expect(inline.getByRole('textbox')).toHaveValue('Draft')
        expect(inbox.getByRole('button', { name: 'tool.submit' })).toBeDisabled()
        expect(approvePermission).toHaveBeenCalledOnce()
    })

    it('requires a check in view mode and shows a missing thread separately from a lock or a completed request', async () => {
        const props = setupActions()
        props.checkPermissionControl
            .mockRejectedValueOnce(new ApiError('thread not found', 409, 'permission_thread_unavailable'))
            .mockRejectedValueOnce(new ApiError('Request no longer pending', 409, 'permission_request_inactive'))
        render(
            <PermissionControlProvider {...props} active mode="view">
                <PermissionFooter {...props} metadata={{ path: '/tmp/project', host: 'Mac', flavor: 'codex' }}
                    tool={makeTool('Bash', { command: 'pwd' })} disabled={false} onDone={vi.fn()} />
            </PermissionControlProvider>
        )
        expect(screen.getByRole('button', { name: 'tool.yes' })).toBeDisabled()
        fireEvent.click(screen.getByRole('button', { name: 'tool.permissionControl.check' }))
        expect(await screen.findByText('tool.permissionControl.threadUnavailable')).toBeVisible()
        expect(screen.queryByText('tool.permissionControl.locked')).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'tool.permissionControl.recheck' }))
        expect(await screen.findByText('tool.permissionControl.requestInactive')).toBeVisible()
        expect(props.onRefresh).toHaveBeenCalledOnce()
        expect(screen.getByRole('button', { name: 'tool.yes' })).toBeDisabled()
        expect(props.approvePermission).not.toHaveBeenCalled()
    })

    it('does not enable a request from a check superseded by a newer Mac lock', async () => {
        const props = setupActions()
        let confirm!: () => void
        props.checkPermissionControl.mockImplementationOnce(() => new Promise<void>(resolve => { confirm = resolve }))
        const card = (
            <PermissionFooter {...props} metadata={{ path: '/tmp/project', host: 'Mac', flavor: 'codex' }}
                tool={makeTool('Bash', { command: 'pwd' })} disabled={false} onDone={vi.fn()} />
        )
        const { rerender } = render(<PermissionControlProvider {...props} active mode="view">{card}</PermissionControlProvider>)
        fireEvent.click(screen.getByRole('button', { name: 'tool.permissionControl.check' }))
        rerender(<PermissionControlProvider {...props} active mode="queue">{card}</PermissionControlProvider>)
        await act(async () => { confirm() })
        expect(screen.getByText('tool.permissionControl.locked')).toBeVisible()
        expect(screen.getByRole('button', { name: 'tool.yes' })).toBeDisabled()
    })

    it.each([
        ['desktop', new ApiError('No result received', 503, 'operation_unconfirmed')],
        [undefined, new ApiError('Bad gateway', 502)],
        [undefined, new SyntaxError('Invalid JSON in the response')],
    ] as const)('acts directly in mode %s and requires a check after an unconfirmed response', async (mode, error) => {
        const props = setupActions()
        props.approvePermission.mockRejectedValueOnce(error)
        render(
            <PermissionControlProvider {...props} active mode={mode}>
                <PermissionFooter {...props} metadata={{ path: '/tmp/project', host: 'Mac', flavor: 'codex' }}
                    tool={makeTool('Bash', { command: 'pwd' })} disabled={false} onDone={vi.fn()} />
            </PermissionControlProvider>
        )
        fireEvent.click(screen.getByRole('button', { name: 'tool.yes' }))
        expect(await screen.findByText('tool.permissionControl.unconfirmed')).toBeVisible()
        expect(screen.getByRole('button', { name: 'tool.yes' })).toBeDisabled()
        expect(props.approvePermission).toHaveBeenCalledOnce()
        expect(props.checkPermissionControl).not.toHaveBeenCalled()
    })
})

describe('native desktop answers', () => {
    const choices = { isBlocking: false, questions: [{
        id: 'choice', question: 'Choose', isOther: true, options: [{ label: 'Alpha' }, { label: 'Beta' }]
    }] }

    function setup(args: unknown = input, mode: 'queue' | 'view' = 'queue') {
        const props = setupActions()
        const answer = vi.fn().mockResolvedValue({ ok: true, status: 'queued' })
        props.api.answerDesktopQuestion = answer
        const done = vi.fn()
        const tree = (desktopAnswer: 'ready' | 'sending' | 'queued' | 'unconfirmed', version = 1) => {
            const requests = {
                'request-a': { ...question, arguments: args, desktopAnswer },
                'request-b': { ...question, arguments: { ...input, isBlocking: true }, desktopAnswer: 'ready' as const },
            }
            const other = { ...makeTool(question.tool, requests['request-b'].arguments), permission: { id: 'request-b', status: 'pending' as const } }
            return (
                <PermissionControlProvider {...props} active mode={mode} agentState={{ requests }} agentStateVersion={version}>
                    <div data-testid="inline">
                        <RequestUserInputFooter {...props} tool={makeTool(question.tool, args)} disabled={false} onDone={done} />
                    </div>
                    <div data-testid="blocking">
                        <RequestUserInputFooter {...props} tool={other} disabled={false} onDone={done} />
                    </div>
                    <AsyncQuestionsPanel {...props} requests={requests} disabled={false} />
                </PermissionControlProvider>
            )
        }
        const { rerender } = render(tree('ready'))
        fireEvent.click(screen.getByRole('button', { name: /chat.asyncQuestions.title/ }))
        return { ...props, answer, done, update: (...args: Parameters<typeof tree>) => rerender(tree(...args)),
            inline: within(screen.getByTestId('inline')), inbox: within(screen.getByRole('region')),
            blocking: within(screen.getByTestId('blocking')) }
    }

    it.each(['queue', 'view'] as const)('locks this question in both places without granting %s control', async mode => {
        const { inline, inbox, blocking, answer, done, approvePermission, denyPermission, checkPermissionControl, update } = setup(input, mode)
        let finish!: () => void
        answer.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ ok: true, status: 'queued' }) }))
        expect(blocking.getByRole('textbox')).toBeDisabled()
        fireEvent.change(inline.getByRole('textbox'), { target: { value: 'keep' } })
        fireEvent.click(inline.getByRole('button', { name: 'chat.asyncQuestions.confirm' }))
        expect(inbox.getByRole('button', { name: 'button.dismiss' })).toBeDisabled()
        expect(inbox.getByRole('textbox')).toBeDisabled()
        expect(inline.getByText('tool.permissionControl.sending')).toBeVisible()
        update('ready', 2) // An unrelated state update arrived before the receipt.
        expect(inbox.getByRole('textbox')).toBeDisabled()
        await act(async () => finish())
        update('ready', 2)
        expect(inbox.getByText('tool.permissionControl.queued')).toBeVisible()
        expect(inline.getByRole('textbox')).toHaveValue('keep')
        expect(answer).toHaveBeenCalledExactlyOnceWith(sessionId, 'request-a', { answers: { answer: { answers: ['user_note: keep'] } } })
        update('unconfirmed', 3)
        expect(inbox.getByText('tool.permissionControl.unconfirmed')).toBeVisible()
        fireEvent.click(inbox.getByRole('button', { name: 'tool.permissionControl.recheck' }))
        expect(inline.getByRole('textbox')).toBeDisabled()
        expect(blocking.getByRole('textbox')).toBeDisabled()
        expect(done).not.toHaveBeenCalled()
        expect(approvePermission).not.toHaveBeenCalled()
        expect(denyPermission).not.toHaveBeenCalled()
        expect(checkPermissionControl).not.toHaveBeenCalled()
    })

    it('retains a draft after rejection and locks an ambiguous retry until the Runner reports ready', async () => {
        const { inline, inbox, answer, update } = setup()
        answer.mockRejectedValueOnce(new ApiError('rejected', 409, 'operation_rejected', '{"error":"try again"}'))
            .mockRejectedValueOnce(new TypeError('connection lost'))
        fireEvent.change(inline.getByRole('textbox'), { target: { value: 'draft' } })
        fireEvent.click(inline.getByRole('button', { name: 'chat.asyncQuestions.confirm' }))
        expect(await inline.findByText('try again')).toBeVisible()
        expect(inline.getByRole('textbox')).toHaveValue('draft')
        fireEvent.click(inline.getByRole('button', { name: 'chat.asyncQuestions.confirm' }))
        expect(await inbox.findByText('tool.permissionControl.unconfirmed')).toBeVisible()
        update('ready')
        expect(inline.getByRole('textbox')).toBeDisabled()
        update('ready', 2)
        expect(inline.getByRole('textbox')).toBeEnabled()
        expect(inline.getByRole('textbox')).toHaveValue('draft')
        expect(answer).toHaveBeenCalledTimes(2)
    })

    it('uses deny for an optional dismissal, even while the Mac owns the session', async () => {
        const { inline, inbox, answer, done, denyPermission } = setup()
        fireEvent.click(inline.getByRole('button', { name: 'button.dismiss' }))
        await waitFor(() => expect(done).toHaveBeenCalledOnce())
        expect(denyPermission).toHaveBeenCalledExactlyOnceWith(sessionId, 'request-a')
        expect(answer).not.toHaveBeenCalled()
        expect(inbox.getByRole('textbox')).toBeDisabled()
    })

    it.each([false, true])('keeps Other and multi-select manual in the PWA (multiple=%s)', async multiple => {
        const original = Object.getOwnPropertyDescriptor(navigator, 'standalone')
        Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
        try {
            const { inline, answer, done } = setup({ ...choices, questions: [{ ...choices.questions[0], multiple }] })
            answer.mockResolvedValueOnce({ ok: true, status: 'resolved' })
            if (multiple) {
                fireEvent.click(inline.getByRole('checkbox', { name: 'Alpha' }))
                fireEvent.click(inline.getByRole('checkbox', { name: 'Beta' }))
            } else {
                fireEvent.click(inline.getByRole('radio', { name: /otherLabel/ }))
                fireEvent.click(inline.getByRole('button', { name: 'chat.asyncQuestions.confirm' }))
                fireEvent.change(inline.getByRole('textbox'), { target: { value: 'Gamma' } })
            }
            expect(answer).not.toHaveBeenCalled()
            fireEvent.click(inline.getByRole('button', { name: 'chat.asyncQuestions.confirm' }))
            expect(await inline.findByText('tool.permissionControl.sending')).toBeVisible()
            expect(answer).toHaveBeenCalledExactlyOnceWith(sessionId, 'request-a', {
                answers: { choice: { answers: multiple ? ['Alpha', 'Beta'] : ['None of the above', 'user_note: Gamma'] } }
            })
            expect(done).not.toHaveBeenCalled()
        } finally {
            if (original) Object.defineProperty(navigator, 'standalone', original)
            else Reflect.deleteProperty(navigator, 'standalone')
        }
    })
})
