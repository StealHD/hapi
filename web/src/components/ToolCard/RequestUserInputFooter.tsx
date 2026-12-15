import { ControlTextarea } from '@/components/ui/glass-controls'
import { Toolbar, ToolbarButton, ToolbarSeparator } from '@ui-sdk/react/toolbar'
import { ComposerGlass } from '@/components/ui/ChatGlassSurface'
import './question-glass.css'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { apiErrorMessage, type ApiClient } from '@/api/client'
import type { ChatToolCall } from '@/chat/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { MarkdownRenderer } from '@/components/MarkdownRenderer'
import {
    REQUEST_USER_INPUT_OTHER,
    isRequestUserInputToolName,
    isAsyncRequestUserInput,
    parseRequestUserInputInput,
    formatRequestUserInputAnswers,
    isRequestUserInputQuestionAnswered,
    isRequestUserInputUrlConfirmed,
    openRequestUserInputUrl,
    requestUserInputOptions,
    selectRequestUserInputOption,
    type RequestUserInputOption,
    type RequestUserInputQuestion
} from '@/components/ToolCard/requestUserInput'
import { cn } from '@/lib/utils'
import { usePlatform } from '@/hooks/usePlatform'
import { Spinner } from '@/components/Spinner'
import { useTranslation } from '@/lib/use-translation'
import { PermissionControlNotice, usePermissionControl } from '@/components/ToolCard/PermissionControl'
import { AskUserQuestionOptionRow, askUserQuestionNavButtonClassName } from '@/components/ToolCard/askUserQuestionOptionCard'

type QuestionState = {
    selected: string[]
    userNote: string
    noteExpanded: boolean
}

// Same shape as Submit, quieter colors.
const addNoteButtonClassName = 'h-8 rounded-full border border-[var(--app-border)] bg-[var(--app-subtle-bg)] px-3.5 text-[var(--app-hint)] hover:bg-[var(--app-secondary-bg)] hover:text-[var(--app-fg)]'

export function RequestUserInputFooter(props: {
    api: ApiClient
    sessionId: string
    tool: ChatToolCall
    disabled: boolean
    onDone: () => void
    desktopGroup?: {
        glass?: boolean
        requestIds: string[]
        turnId?: string
        targetRequestId?: string
        targetVersion?: number
    }
}) {
    const { t } = useTranslation()
    const { haptic } = usePlatform()
    const permission = props.tool.permission
    const group = props.desktopGroup
    const glass = group?.glass
    const parsed = useMemo(() => parseRequestUserInputInput(props.tool.input), [props.tool.input])
    const questions = parsed.questions
    const isAsync = isAsyncRequestUserInput(props.tool.name, props.tool.input)
    const [step, setStep] = useState(0)
    const total = Math.max(1, questions.length)
    const clampedStep = Math.min(Math.max(step, 0), total - 1)
    const currentQuestion = questions[clampedStep] as RequestUserInputQuestion | undefined
    const currentRequest = group?.requestIds[clampedStep] ?? permission?.id
    const control = usePermissionControl(permission?.status === 'pending' ? currentRequest : undefined, props.disabled, isAsync)
    const desktop = Boolean(control.desktopAction)
    const blocked = control.blocked || Boolean(group && !desktop)
    const [stateByQuestion, setStateByQuestion] = useState<Record<string, QuestionState>>({})

    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const questionScrollRef = useRef<HTMLDivElement>(null)
    const noteRef = useRef<HTMLTextAreaElement>(null)
    const shouldFocusNoteRef = useRef(false)

    // The keyboard can shrink the visible panel after the field gained focus.
    // Scroll only the question body, never the conversation below the panel.
    useEffect(() => {
        const body = questionScrollRef.current
        if (!glass || !body || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(() => {
            const field = document.activeElement
            if (!(field instanceof HTMLTextAreaElement) || !body.contains(field) || !body.clientHeight) return
            const bounds = body.getBoundingClientRect()
            const input = field.getBoundingClientRect()
            if (input.top < bounds.top || input.height >= bounds.height) {
                body.scrollTop += input.top - bounds.top
            } else if (input.bottom > bounds.bottom) {
                body.scrollTop += input.bottom - bounds.bottom
            }
        })
        observer.observe(body)
        return () => observer.disconnect()
    }, [glass, currentQuestion?.id])

    useEffect(() => {
        setStep(0)
        const initial: Record<string, QuestionState> = {}
        for (const q of questions) {
            const userNote = q.prefill ?? ''
            initial[q.id] = {
                selected: [],
                userNote,
                noteExpanded: userNote.trim().length > 0
            }
        }
        setStateByQuestion(initial)
        setLoading(false)
        setError(null)
        shouldFocusNoteRef.current = false
    }, [props.sessionId, props.tool.id, group ? undefined : permission?.id])

    const targetIndex = group?.targetRequestId ? group.requestIds.indexOf(group.targetRequestId) : -1
    useEffect(() => {
        if (targetIndex < 0) return
        setStep(targetIndex)
        setError(null)
        shouldFocusNoteRef.current = false
    }, [targetIndex, group?.targetVersion])

    useEffect(() => {
        if (!shouldFocusNoteRef.current || !noteRef.current) return
        shouldFocusNoteRef.current = false
        noteRef.current.focus()
        noteRef.current.scrollIntoView?.({ block: 'nearest' })
    })

    if (!permission || permission.status !== 'pending') return null
    if (!isRequestUserInputToolName(props.tool.name)) return null

    const run = async (answers?: ReturnType<typeof formatRequestUserInputAnswers>) => {
        if (blocked || loading) return
        setLoading(true)
        setError(null)
        try {
            if (control.desktopAction) {
                if (answers && group && group.requestIds.length > 1) {
                    if (!await control.desktopAction({ ...answers, turnId: group.turnId }, group.requestIds)) return
                } else if (!await control.desktopAction(answers)) return
            } else if (!group) {
                const action = () => answers
                    ? props.api.approvePermission(props.sessionId, permission.id, answers)
                    : props.api.denyPermission(props.sessionId, permission.id)
                if (await (control.submit?.(action) ?? action()) === false) return
            } else return
            haptic.notification('success')
            props.onDone()
        } catch (e) {
            haptic.notification('error')
            setError(apiErrorMessage(e, t('dialog.error.default')))
        } finally {
            setLoading(false)
        }
    }

    const validationError = (question: RequestUserInputQuestion): string | null => {
        const draft = stateByQuestion[question.id]
        if (desktop && question.isOther && draft?.selected.includes(REQUEST_USER_INPUT_OTHER) && !draft.userNote.trim()) {
            return t('tool.requestUserInput.textPlaceholder')
        }
        return isRequestUserInputQuestionAnswered(question, draft) ? null : t('tool.selectOption')
    }

    const submit = async () => {
        if (blocked || loading) return

        for (let i = 0; i < questions.length; i += 1) {
            const message = validationError(questions[i])
            if (message) {
                setError(message)
                setStep(i)
                return
            }
        }

        // Preserve native order and never include a removed sibling's old draft.
        const drafts = Object.fromEntries(questions.map(q => [q.id, stateByQuestion[q.id] ?? { selected: [], userNote: '' }]))
        const formattedAnswers = formatRequestUserInputAnswers(drafts, questions)

        if (parsed.url) {
            if (!isRequestUserInputUrlConfirmed(parsed, drafts)) {
                setError(t('tool.selectOption'))
                return
            }
            if (!openRequestUserInputUrl(parsed.url)) {
                setError(t('tool.requestUserInput.popupBlocked'))
                haptic.notification('error')
                return
            }
        }

        await run(formattedAnswers)
    }

    const next = () => {
        if (!currentQuestion) return
        const message = validationError(currentQuestion)
        if (!blocked && message) {
            setError(message)
            return
        }
        setError(null)
        shouldFocusNoteRef.current = false
        setStep((s) => Math.min(s + 1, questions.length - 1))
    }

    const dismiss = async () => {
        if (!isAsync || blocked || loading) return
        await run()
    }

    const prev = () => {
        setError(null)
        shouldFocusNoteRef.current = false
        setStep((s) => Math.max(s - 1, 0))
    }

    const requestNoteFocus = () => {
        if (noteRef.current) {
            shouldFocusNoteRef.current = false
            noteRef.current.focus()
            noteRef.current.scrollIntoView?.({ block: 'nearest' })
        } else {
            shouldFocusNoteRef.current = true
        }
    }

    const selectOption = (question: RequestUserInputQuestion, option: RequestUserInputOption) => {
        haptic.selection()
        setError(null)
        const current = stateByQuestion[question.id] ?? { selected: [], userNote: question.prefill ?? '', noteExpanded: false }
        const drafts = {
            ...stateByQuestion,
            [question.id]: {
                ...current,
                selected: selectRequestUserInputOption(question, current.selected, option),
                noteExpanded: current.noteExpanded || Boolean(option.isOther)
            }
        }
        setStateByQuestion(drafts)
        if (option.isOther) requestNoteFocus()
    }

    const expandNote = (question: RequestUserInputQuestion) => {
        setStateByQuestion((prev) => {
            const current = prev[question.id] ?? { selected: [], userNote: question.prefill ?? '', noteExpanded: false }
            return {
                ...prev,
                [question.id]: {
                    ...current,
                    noteExpanded: true
                }
            }
        })
        requestNoteFocus()
    }

    const updateUserNote = (question: RequestUserInputQuestion, value: string) => {
        setStateByQuestion((prev) => {
            const current = prev[question.id] ?? { selected: [], userNote: question.prefill ?? '', noteExpanded: false }
            return {
                ...prev,
                [question.id]: {
                    ...current,
                    userNote: value
                }
            }
        })
    }

    const currentState = currentQuestion ? stateByQuestion[currentQuestion.id] : null
    const isPureTextQuestion = currentQuestion && currentQuestion.options.length === 0
    const hasSelection = (currentState?.selected.length ?? 0) > 0
    const hasNoteContent = (currentState?.userNote.trim().length ?? 0) > 0
    const isNoteExpanded = Boolean(currentState?.noteExpanded) || hasNoteContent
    const showAddNote = !isPureTextQuestion && (hasSelection || desktop) && !isNoteExpanded
    const otherSelected = desktop && currentQuestion?.isOther && currentState?.selected.includes(REQUEST_USER_INPUT_OTHER)

    const actions = [
        ...(showAddNote && currentQuestion ? [{
            id: 'note',
            label: t('tool.requestUserInput.addNote'),
            onClick: () => expandNote(currentQuestion),
            disabled: blocked || loading
        }] : []),
        ...(isAsync ? [{
            id: 'dismiss',
            label: t('button.dismiss'),
            title: t('tool.requestUserInput.dismissHint'),
            onClick: dismiss,
            disabled: blocked || loading
        }] : []),
        ...(questions.length > 1 && (!group || clampedStep > 0) ? [{
            id: 'previous',
            label: t(desktop ? 'chat.asyncQuestions.prev' : 'tool.prev'),
            onClick: prev,
            disabled: props.disabled || loading || clampedStep === 0
        }] : [])
    ]
    const primaryClasses = glass ? 'chat-question-primary' : cn(askUserQuestionNavButtonClassName, group && 'chat-question-primary px-2.5')

    return (
        <div
            className={group
                ? 'chat-question-step glass-row flex max-h-[min(42dvh,calc(var(--app-viewport-height,100dvh)*0.46))] flex-col pt-1'
                : 'glass-row mt-3 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] p-3'}
            data-pending-request-id={group ? currentRequest : undefined}
            data-question-glass={glass || undefined}
        >
            {!group && (!desktop || !control.blocked) ? (
                <div className="mb-2 flex items-center justify-between gap-2 text-xs text-[var(--app-hint)]">
                    {t('tool.waitingForReply')}
                </div>
            ) : null}
            {!group && (!desktop || questions.length > 1) ? (
                <div className="flex items-center gap-2">
                    <Badge variant="default">{t('tool.question')}</Badge>
                    <span className="font-mono text-xs text-[var(--app-hint)]">
                        [{clampedStep + 1}/{total}]
                    </span>
                </div>
            ) : null}

            <PermissionControlNotice {...control} />

            {error ? (
                <div className="mt-2 text-xs text-red-600">
                    {error}
                </div>
            ) : null}

            {currentQuestion ? (
                <div
                    key={currentQuestion.id}
                    ref={questionScrollRef}
                    className={group ? 'min-h-0 overflow-y-auto overscroll-contain px-0.5' : 'mt-3'}
                >
                    {currentQuestion.question ? (
                        <div className={group ? 'flex items-start gap-3' : undefined}>
                            <div className="min-w-0 flex-1">
                                <MarkdownRenderer content={currentQuestion.question} className={glass ? 'chat-question-title' : undefined} />
                            </div>
                            {group && total > 1 ? (
                                <span className={glass ? 'chat-question-index tabular-nums' : 'pt-1 text-xs tabular-nums text-[var(--app-hint)]'} aria-live="polite">
                                    {clampedStep + 1} / {total}
                                </span>
                            ) : null}
                        </div>
                    ) : null}

                    {isPureTextQuestion ? (
                        // Pure text question - show only textarea
                        <ControlTextarea
                            value={currentState?.userNote ?? ''}
                            onChange={(e) => updateUserNote(currentQuestion, e.target.value)}
                            disabled={blocked || loading}
                            placeholder={currentQuestion.placeholder ?? t('tool.requestUserInput.textPlaceholder')}
                            className="mt-3 w-full min-h-[88px] resize-y rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm text-[var(--app-fg)] placeholder:text-[var(--app-hint)] focus:outline-none focus:ring-2 focus:ring-[var(--app-button)] focus:border-transparent disabled:opacity-50"
                        />
                    ) : (
                        // Question with options
                        <>
                            <div className="chat-question-options mt-3 flex flex-col gap-1">
                                {requestUserInputOptions(currentQuestion).map((opt, optIdx) => {
                                    const isSelected = currentState?.selected.includes(opt.label) ?? false
                                    return (
                                        <AskUserQuestionOptionRow
                                            key={optIdx}
                                            glass={glass}
                                            mode={currentQuestion.multiple ? 'multi' : 'single'}
                                            checked={isSelected}
                                            disabled={blocked || loading}
                                            title={opt.isOther ? t('tool.requestUserInput.otherLabel') : opt.label}
                                            description={opt.isOther
                                                ? desktop ? null : t('tool.requestUserInput.otherDescription')
                                                : opt.description}
                                            markdown
                                            onClick={() => selectOption(currentQuestion, opt)}
                                        />
                                    )
                                })}
                            </div>

                            {isNoteExpanded ? (
                                <div className="mt-3">
                                    <div className={group && otherSelected ? 'sr-only' : 'text-xs text-[var(--app-hint)] mb-1'}>
                                        {t(otherSelected ? 'tool.requestUserInput.otherLabel' : 'tool.requestUserInput.noteLabel')}
                                    </div>
                                    <ControlTextarea
                                        ref={noteRef}
                                        aria-label={t(otherSelected ? 'tool.requestUserInput.otherLabel' : 'tool.requestUserInput.noteLabel')}
                                        value={currentState?.userNote ?? ''}
                                        onChange={(e) => updateUserNote(currentQuestion, e.target.value)}
                                        disabled={blocked || loading}
                                        placeholder={t(otherSelected ? 'tool.requestUserInput.textPlaceholder' : 'tool.requestUserInput.notePlaceholder')}
                                        className="w-full min-h-[60px] resize-y rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] px-3 py-2 text-sm text-[var(--app-fg)] placeholder:text-[var(--app-hint)] focus:outline-none focus:ring-2 focus:ring-[var(--app-button)] focus:border-transparent disabled:opacity-50"
                                    />
                                </div>
                            ) : null}
                        </>
                    )}
                </div>
            ) : null}

            <div
                data-testid="request-user-input-actions"
                className={cn(
                    'mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--app-border)] pt-3',
                    group && 'chat-question-actions shrink-0'
                )}
            >
                {glass && actions.length > 0 ? (
                    <Toolbar orientation="horizontal" aria-label={t('chat.asyncQuestions.title')}
                        className="chat-question-secondary">
                        <ComposerGlass />
                        {actions.map(({ id, label, ...action }, index) => (
                            <Fragment key={id}>
                                {index > 0 && <ToolbarSeparator className="chat-question-separator" />}
                                <ToolbarButton type="button" {...action}>{label}</ToolbarButton>
                            </Fragment>
                        ))}
                    </Toolbar>
                ) : (
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {actions.map(({ id, label, ...action }) => (
                            <Button key={id} type="button" size="sm" {...action}
                                variant={id === 'note' ? 'secondary' : 'outline'}
                                className={cn(id === 'note' ? addNoteButtonClassName : askUserQuestionNavButtonClassName, group && 'px-2.5')}>
                                {label}
                            </Button>
                        ))}
                    </div>
                )}

                <div className="flex items-center gap-2">
                    {questions.length > 1 && clampedStep < questions.length - 1 ? (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={props.disabled || loading || Boolean(group && !blocked && currentQuestion && validationError(currentQuestion))}
                            onClick={next}
                            className={primaryClasses}
                        >
                            {t(desktop ? 'chat.asyncQuestions.next' : 'tool.next')}
                        </Button>
                    ) : (
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={blocked || loading || Boolean(group && currentQuestion && validationError(currentQuestion))}
                            onClick={() => void submit()}
                            aria-busy={loading}
                            className={cn(primaryClasses, 'gap-2')}
                        >
                            {loading ? (
                                <Spinner size="sm" label={null} className="text-[var(--app-fg)]" />
                            ) : null}
                            {/* Keep the label element stable if browser translation replaces its text node. */}
                            <span>{loading ? t('tool.submitting') : t(desktop ? 'chat.asyncQuestions.confirm' : 'tool.submit')}</span>
                        </Button>
                    )}
                </div>
            </div>
        </div>
    )
}
