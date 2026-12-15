import { isObject } from '@hapi/protocol'
import { useQuestionLocator } from './PermissionControl'
import { useTranslation } from '@/lib/use-translation'
import type { ChatToolCall } from '@/chat/types'
import { isAsyncRequestUserInput, parseRequestUserInputAnswers, parseRequestUserInputInput } from './requestUserInput'

function nativeResult(value: unknown) {
    // Older transcript rows stored the JSON payload as text.
    if (typeof value === 'string') {
        try { value = JSON.parse(value) } catch { return null }
    }
    return isObject(value) ? value : null
}

/** Native optional questions have a thread-scoped id. A transcript entry
 * alone never grants a new answer, including when the live state got pruned. */
export function isHistoricalCodexQuestion(tool: ChatToolCall): boolean {
    if (!tool.id.startsWith('codex-async-question:')
        && !(tool.id.startsWith('codex-agent:') && tool.id.includes(':call:codex-async-question:'))) return false
    const result = nativeResult(tool.result)
    const expired = result?.status === 'canceled' && result.reason === 'expired'
    // A result may be in the loaded page before its original question.
    if (tool.name === 'Tool' && expired && !tool.input) return true
    if (!isAsyncRequestUserInput(tool.name, tool.input)) return false
    if (tool.permission?.decision === 'denied') return false
    return expired || result?.status === 'resolved' || tool.permission?.status !== 'pending'
}

export function isPendingCodexQuestion(tool: ChatToolCall): boolean {
    return tool.permission?.status === 'pending' && tool.permission.id.startsWith('codex-async-question:')
        && isAsyncRequestUserInput(tool.name, tool.input) && !isHistoricalCodexQuestion(tool)
}

function PendingQuestionLink({ text, onClick }: { text: string; onClick: () => void }) {
    const { t } = useTranslation()
    return (
        <button
            type="button"
            className="text-left underline decoration-[var(--app-border)] underline-offset-4 hover:text-[var(--app-link)]"
            title={t('chat.asyncQuestions.locate')}
            onClick={onClick}
        >{text}</button>
    )
}

export function CodexQuestionHistory({ tool }: { tool: ChatToolCall }) {
    const locate = useQuestionLocator()
    const target = isPendingCodexQuestion(tool) ? tool.permission?.id : undefined
    const { questions } = parseRequestUserInputInput(tool.input)
    if (!questions.length) return null
    // A queued or unconfirmed local choice is not evidence of an answer.
    const result = nativeResult(tool.result)
    const receipt = (tool.permission?.status === 'resolved' ? tool.permission.answers : undefined)
        ?? (result?.status === 'resolved' ? result.answers : undefined)
    const answers = parseRequestUserInputAnswers(receipt, questions)
    return (
        <div data-hapi-source-message-id={`tool-call:${tool.id}`} className="space-y-2 whitespace-pre-wrap break-words">
            {questions.map(question => {
                const answer = answers?.[question.id]
                const text = answer && [...answer.selected, answer.userNote].filter(Boolean).join('\n')
                return (
                    <div key={question.id}>
                        {target && locate ? (
                            <PendingQuestionLink text={question.question} onClick={() => locate(target)} />
                        ) : <p>{question.question}</p>}
                        {text ? <p className="mt-1 text-[var(--app-hint)]">{text}</p> : null}
                    </div>
                )
            })}
        </div>
    )
}
