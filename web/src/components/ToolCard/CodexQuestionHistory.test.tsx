import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ChatBlock, ChatToolCall } from '@/chat/types'
import { CodexQuestionHistory, hideWindowsAnswerEchoes, isHistoricalCodexQuestion } from './CodexQuestionHistory'

const question = JSON.stringify(['request_user_input_async', 'item', 1])
const id = 'codex-async-question:' + JSON.stringify(['thread', question])
const input = { isBlocking: false, questions: [{ id: question, question: 'Where?', options: [{ label: 'Local' }] }] }
const tool: ChatToolCall = {
    name: 'request_user_input', id, input, state: 'running', description: null, createdAt: 1,
    startedAt: 1, completedAt: null, execStartedAt: null, execCompletedAt: null,
}
const expired = { status: 'canceled' as const, reason: 'expired' }

describe('Codex optional question history', () => {
    it('only hides an answer when a visible card has the exact matching ID, question and confirmed text', () => {
        const card = { kind: 'tool-call', tool: { ...tool, result: { status: 'resolved', answers: {
            [question]: { answers: ['Local'] }
        } } } } as ChatBlock
        const echo = { kind: 'user-text', id: 'm', text: 'Where?\nLocal', localId: id + ':answer', createdAt: 2 } as const
        const normal = { ...echo, localId: 'manual' }
        const raw = [card, echo, normal]
        expect(hideWindowsAnswerEchoes(raw, 'thread')).toEqual([card, normal])
        expect(raw).toHaveLength(3)
        expect(hideWindowsAnswerEchoes(raw, 'other')).toBe(raw)
        expect(hideWindowsAnswerEchoes([echo], 'thread')).toEqual([echo])
        expect(hideWindowsAnswerEchoes([card, { ...echo, text: echo.text + ' plus more' }], 'thread')).toHaveLength(2)
        expect(hideWindowsAnswerEchoes([{ kind: 'tool-call', tool } as ChatBlock, echo], 'thread')).toHaveLength(2)
    })

    it('preserves a multi-question answer if one card is missing', () => {
        const rows = ['first', 'second'].map((name, index) => {
            const key = JSON.stringify(['request_user_input_async', 'call', index])
            const call = 'codex-async-question:' + JSON.stringify(['thread', key])
            return { kind: 'tool-call', tool: { ...tool, id: call, input: { isBlocking: false,
                questions: [{ id: key, question: name }] }, result: { status: 'resolved',
                answers: { [key]: { answers: ['user_note: OK'] } } } } } as ChatBlock
        })
        const echo = { kind: 'user-text', id: 'm', text: 'first\nOK\n\nsecond\nOK',
            localId: (rows[0] as Extract<ChatBlock, { kind: 'tool-call' }>).tool.id + ':answer', createdAt: 3 } as const
        expect(hideWindowsAnswerEchoes([...rows, echo], 'thread')).toEqual(rows)
        expect(hideWindowsAnswerEchoes([rows[0]!, echo], 'thread')).toHaveLength(2)
    })

    it('keeps a historical question in place without any controls or outcome', () => {
        const old = { ...tool, permission: { id, ...expired } }
        expect(isHistoricalCodexQuestion(old)).toBe(true)
        const { container } = render(<CodexQuestionHistory tool={old} />)
        expect(container.textContent).toBe('Where?')
        expect(container.firstChild).toHaveAttribute('data-hapi-source-message-id', 'tool-call:' + id)
        expect(screen.queryByRole('button')).toBeNull()
    })

    it('respects expiry from a transcript result and does not require a retained completedRequests row', () => {
        expect(isHistoricalCodexQuestion({ ...tool, result: expired, permission: { id, status: 'pending' } })).toBe(true)
        expect(isHistoricalCodexQuestion({ ...tool, id: 'codex-agent:thread:call:' + id })).toBe(true)
        expect(isHistoricalCodexQuestion(tool)).toBe(true)
        const result = { ...tool, name: 'Tool', input: null, result: expired }
        expect(isHistoricalCodexQuestion(result)).toBe(true)
        expect(render(<CodexQuestionHistory tool={result} />).container).toBeEmptyDOMElement()
    })

    it('only renders actual native answers, including persisted JSON results', () => {
        const answers = { [question]: { answers: ['user_note: Original answer'] } }
        const { rerender } = render(<CodexQuestionHistory tool={{ ...tool, result: { status: 'queued', answers } }} />)
        expect(screen.queryByText('Original answer')).toBeNull()
        rerender(<CodexQuestionHistory tool={{ ...tool, result: JSON.stringify({ status: 'resolved', answers }) }} />)
        expect(screen.getByText('Original answer')).toBeVisible()
        expect(screen.queryByText('Local')).toBeNull()
    })

    it('preserves current questions, actual dismissals, blocking approvals and other agents', () => {
        expect(isHistoricalCodexQuestion({ ...tool, permission: { id, status: 'pending' } })).toBe(false)
        expect(isHistoricalCodexQuestion({ ...tool, permission: { id, status: 'canceled', decision: 'denied' } })).toBe(false)
        expect(isHistoricalCodexQuestion({ ...tool, input: { ...input, isBlocking: true } })).toBe(false)
        expect(isHistoricalCodexQuestion({ ...tool, id: 'ordinary', result: expired })).toBe(false)
    })
})
