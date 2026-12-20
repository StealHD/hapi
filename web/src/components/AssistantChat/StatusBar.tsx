import { ChatPopoverContent, ComposerGlass, useChatGlass } from '@/components/ui/ChatGlassSurface'
import { ControlButton } from '@/components/ui/glass-controls'
import { StatusChevron, useComposerPanels, useDesktopQuestionToggle } from './ComposerPanels'
import { formatCodexReasoningEffortLabel } from './codexReasoningEffortOptions'
import '../chat-chrome.css'
import {
    getCodexCollaborationModeLabel,
    getCopilotAgentModeLabel,
    getPermissionModeLabel,
    getPermissionModeTone,
    isPermissionModeAllowedForFlavor
} from '@hapi/protocol'
import type { PermissionModeTone } from '@hapi/protocol'
import * as Popover from '@radix-ui/react-popover'
import { Children, useMemo, useState } from 'react'
import type { AgentState, CodexCollaborationMode, PermissionMode } from '@/types/api'
import type { ConversationStatus } from '@/realtime/types'
import {
    formatReasoningLabel,
    formatCompactReasoningLabel,
    getReasoningEffortForFlavor,
    shouldShowReasoningStatusLabel
} from '@/lib/codexStatusLabels'
import { isFastServiceTier } from './codexFastMode'
import { CodexTurnUsageButton, TurnElapsed } from './CodexTurnUsageButton'
import { AgentQuotaStatus } from './AgentQuotaStatus'
import { useTranslation, type I18nContextValue } from '@/lib/use-translation'
import { useDesktopAnswerLabel } from '@/components/ToolCard/PermissionControl'
import { useSessionHeaderMetadata } from '@/hooks/useSessionHeaderMetadata'
import {
    isDesktopQuestionGroup,
    getPendingRequestDetail,
    getPendingRequestEntries,
    getPendingRequestStatusText,
    type PendingRequestEntry
} from '@/lib/pendingRequests'

// Vibing messages for thinking state
const VIBING_MESSAGES = [
    "Accomplishing", "Actioning", "Actualizing", "Baking", "Booping", "Brewing",
    "Calculating", "Cerebrating", "Channelling", "Churning", "Clauding", "Coalescing",
    "Cogitating", "Computing", "Combobulating", "Concocting", "Conjuring", "Considering",
    "Contemplating", "Cooking", "Crafting", "Creating", "Crunching", "Deciphering",
    "Deliberating", "Determining", "Discombobulating", "Divining", "Doing", "Effecting",
    "Elucidating", "Enchanting", "Envisioning", "Finagling", "Flibbertigibbeting",
    "Forging", "Forming", "Frolicking", "Generating", "Germinating", "Hatching",
    "Herding", "Honking", "Ideating", "Imagining", "Incubating", "Inferring",
    "Manifesting", "Marinating", "Meandering", "Moseying", "Mulling", "Mustering",
    "Musing", "Noodling", "Percolating", "Perusing", "Philosophising", "Pontificating",
    "Pondering", "Processing", "Puttering", "Puzzling", "Reticulating", "Ruminating",
    "Scheming", "Schlepping", "Shimmying", "Simmering", "Smooshing", "Spelunking",
    "Spinning", "Stewing", "Sussing", "Synthesizing", "Thinking", "Tinkering",
    "Transmuting", "Unfurling", "Unravelling", "Vibing", "Wandering", "Whirring",
    "Wibbling", "Wizarding", "Working", "Wrangling"
]

const PERMISSION_TONE_CLASSES: Record<PermissionModeTone, string> = {
    neutral: 'text-[var(--app-hint)]',
    info: 'text-[var(--app-link)]',
    warning: 'text-[var(--app-badge-warning-text)]',
    danger: 'text-[var(--app-badge-error-text)]'
}

function getConnectionStatus(
    active: boolean,
    thinking: boolean,
    pendingRequests: readonly PendingRequestEntry[],
    voiceStatus: ConversationStatus | undefined,
    backgroundTaskCount: number,
    t: I18nContextValue['t'],
    locale: I18nContextValue['locale']
): { text: string; color: string; dotColor: string; isPulsing: boolean; hasPendingRequests: boolean } {
    // Voice connecting takes priority
    if (voiceStatus === 'connecting') {
        return {
            text: t('voice.connecting'),
            color: 'text-[var(--app-link)]',
            dotColor: 'bg-[var(--app-link)]',
            isPulsing: true,
            hasPendingRequests: false
        }
    }

    if (!active) {
        return {
            text: t('misc.offline'),
            color: 'text-[var(--app-hint)]',
            dotColor: 'bg-[var(--app-hint)]',
            isPulsing: false,
            hasPendingRequests: false
        }
    }

    const pendingText = getPendingRequestStatusText(pendingRequests, t)
    if (pendingText) {
        return {
            text: pendingText,
            color: 'text-[var(--app-badge-warning-text)]',
            dotColor: 'bg-[var(--app-badge-warning-text)]',
            isPulsing: true,
            hasPendingRequests: true
        }
    }

    if (thinking) {
        const vibingMessage = locale === 'en'
            ? VIBING_MESSAGES[Math.floor(Math.random() * VIBING_MESSAGES.length)].toLowerCase()
            : t('session.item.thinking')
        return {
            text: vibingMessage + '…',
            color: 'text-[var(--app-link)]',
            dotColor: 'bg-[var(--app-link)]',
            isPulsing: true,
            hasPendingRequests: false
        }
    }

    if (backgroundTaskCount > 0) {
        return {
            text: t(backgroundTaskCount === 1 ? 'session.tooltip.background.count.one' : 'session.tooltip.background.count.other', { count: backgroundTaskCount }),
            color: 'text-[var(--app-link)]',
            dotColor: 'bg-[var(--app-link)]',
            isPulsing: true,
            hasPendingRequests: false
        }
    }

    return {
        text: t('misc.online'),
        color: 'text-[var(--app-hint)]',
        dotColor: 'bg-[var(--app-badge-success-text)]',
        isPulsing: false,
        hasPendingRequests: false
    }
}

export function shouldShowCodexFastBadge(
    agentFlavor: string | null | undefined,
    serviceTier: string | null | undefined
): boolean {
    return agentFlavor === 'codex' && isFastServiceTier(serviceTier)
}

export type StatusBarInputTranslation = {
    enabled: boolean
    /** State comes from the hub-wide default, not a per-session choice. */
    fromDefault: boolean
    pending: boolean
    onToggle: () => void
}

function TranslateGlyph() {
    return (
        <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24"
            fill="none" stroke="currentColor" strokeWidth="2.2"
            strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m5 8 6 6" />
            <path d="m4 14 6-6 2-3" />
            <path d="M2 5h12" />
            <path d="M7 2h1" />
            <path d="m22 22-5-10-5 10" />
            <path d="M14 18h6" />
        </svg>
    )
}

function InputTranslationChip(props: StatusBarInputTranslation) {
    const { t } = useTranslation()
    const title = props.enabled
        ? t(props.fromDefault ? 'composer.translate.onDefaultTitle' : 'composer.translate.onTitle')
        : t('composer.translate.offTitle')
    return (
        <ControlButton
            type="button"
            data-testid="composer-translate-toggle"
            aria-pressed={props.enabled}
            aria-label={title}
            title={title}
            disabled={props.pending}
            onClick={props.onToggle}
            className={`relative top-0.5 inline-flex shrink-0 cursor-pointer items-center gap-0.5 self-center rounded-sm bg-transparent p-0 text-[0.8125rem] leading-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)] disabled:cursor-default disabled:opacity-60 ${
                props.enabled ? 'text-[var(--app-link)]' : 'text-[var(--app-hint)] opacity-70 hover:opacity-100'
            }`}
        >
            <TranslateGlyph />
            <span>EN</span>
        </ControlButton>
    )
}

function StatusGroup(props: { floating?: boolean; className: string; children: React.ReactNode }) {
    const showGlass = props.floating && Children.toArray(props.children).length > 0
    return (
        <div data-composer-pill={showGlass ? '' : undefined} className={props.className}>
            {showGlass && <ComposerGlass />}
            {props.children}
        </div>
    )
}

export function StatusBar(props: {
    floating?: boolean
    turnMeter?: boolean
    activeTurnStartedAt?: number | null
    effortControl?: React.ReactNode
    hideConnectionStatus?: boolean
    inputTranslation?: StatusBarInputTranslation
    active: boolean
    /** Session machine for the plan-quota readout. */
    machineId?: string | null
    thinking: boolean
    agentState: AgentState | null | undefined
    backgroundTaskCount?: number
    modelReasoningEffort?: string | null
    defaultModelReasoningEffort?: string | null
    missingEffort?: string
    effort?: string | null
    serviceTier?: string | null
    permissionMode?: PermissionMode
    collaborationMode?: CodexCollaborationMode
    collaborationControl?: React.ReactNode
    copilotAgentMode?: import('@hapi/protocol').CopilotAgentMode
    agentFlavor?: string | null
    voiceStatus?: ConversationStatus
    onPendingRequestClick?: (requestId: string) => void
}) {
    const { t, locale } = useTranslation()
    const { preferences: headerMetadata } = useSessionHeaderMetadata()
    const [pendingMenuOpen, setPendingMenuOpen] = useState(false)
    const pendingRequests = useMemo(
        () => getPendingRequestEntries(props.agentState?.requests),
        [props.agentState?.requests]
    )
    const answerLabel = useDesktopAnswerLabel()
    const questionToggle = useDesktopQuestionToggle()
    const panels = useComposerPanels()
    const glass = useChatGlass()
    const connectionStatus = useMemo(
        () => getConnectionStatus(props.active, props.thinking, pendingRequests, props.voiceStatus, props.backgroundTaskCount ?? 0, t, locale),
        [props.active, props.thinking, pendingRequests, props.voiceStatus, props.backgroundTaskCount, t, locale]
    )

    const grouped = pendingRequests.length > 1 && isDesktopQuestionGroup(pendingRequests)
    const phaseLabel = pendingRequests.length === 1 || grouped ? answerLabel(pendingRequests[0]!.id) : null
    const fullLabel = phaseLabel ?? (grouped ? t('misc.inputRequired') : connectionStatus.text)
    const singleLabel = grouped ? `${fullLabel} · ${pendingRequests.length}` : fullLabel
    const shortLabel = glass && questionToggle && !phaseLabel ? t('composer.replyShort') : fullLabel
    const native = props.agentState?.codexTurnUsage
    const nativeStart = native && !native.finished && native.turnId === props.agentState?.codexActiveTurnId
        ? native.startedAt : undefined
    const startedAt = nativeStart ?? props.activeTurnStartedAt
    const timed = props.active && props.thinking && !connectionStatus.hasPendingRequests && props.voiceStatus !== 'connecting'
        && startedAt != null && startedAt > 0 && props.activeTurnStartedAt !== undefined
    const statusLabel = (
        <>
            <span aria-hidden="true" className={`h-2 w-2 rounded-full ${connectionStatus.dotColor} ${connectionStatus.isPulsing ? 'animate-pulse' : ''}`} />
            <span className={`whitespace-nowrap text-[0.8125rem] ${connectionStatus.color}`}>{connectionStatus.text}</span>
            {timed && <span className="chat-turn-elapsed text-[0.8125rem] text-[var(--app-link)]">
                <TurnElapsed startedAt={startedAt} />
            </span>}
        </>
    )
    const permissionMode = props.permissionMode
    // Copilot always shows permission (including Default) so model=auto sessions
    // still surface the bottom-right mode chip. Other flavors keep Codex-style
    // "hide default" parity.
    const displayPermissionMode = permissionMode
        && !(props.turnMeter && (permissionMode === 'auto' || permissionMode === 'autoReview'))
        && isPermissionModeAllowedForFlavor(permissionMode, props.agentFlavor)
        && (permissionMode !== 'default' || props.agentFlavor === 'copilot')
        ? permissionMode
        : null

    const permissionModeLabel = displayPermissionMode ? getPermissionModeLabel(displayPermissionMode) : null
    const permissionModeTone = displayPermissionMode ? getPermissionModeTone(displayPermissionMode) : null
    const permissionModeColor = permissionModeTone ? PERMISSION_TONE_CLASSES[permissionModeTone] : 'text-[var(--app-hint)]'
    const displayCollaborationMode = props.agentFlavor === 'codex' && props.collaborationMode === 'plan'
        ? props.collaborationMode
        : null
    const collaborationModeLabel = displayCollaborationMode
        ? getCodexCollaborationModeLabel(displayCollaborationMode)
        : null
    const displayCopilotAgentMode = props.agentFlavor === 'copilot'
        && props.copilotAgentMode
        && props.copilotAgentMode !== 'interactive'
        ? props.copilotAgentMode
        : null
    const copilotAgentModeLabel = displayCopilotAgentMode
        ? getCopilotAgentModeLabel(displayCopilotAgentMode)
        : null
    const reasoningEffort = getReasoningEffortForFlavor(
        props.agentFlavor,
        props.modelReasoningEffort,
        props.effort
    )
    const displaysReasoning = shouldShowReasoningStatusLabel(props.agentFlavor, reasoningEffort)
    const reasoningLabel = displaysReasoning
        ? formatReasoningLabel(reasoningEffort, headerMetadata.showLabels)
        : null
    const compactReasoningLabel = displaysReasoning
        ? formatCompactReasoningLabel(reasoningEffort)
        : null
    const hostEffort = compactReasoningLabel && !/^(default|auto)$/.test(compactReasoningLabel)
        ? formatCodexReasoningEffortLabel(compactReasoningLabel)
        : props.defaultModelReasoningEffort ? formatCodexReasoningEffortLabel(props.defaultModelReasoningEffort)
            : props.missingEffort ?? (props.defaultModelReasoningEffort === null ? t('composer.effortAuto') : null)
    const codexFastMode = shouldShowCodexFastBadge(props.agentFlavor, props.serviceTier)

    return (
        <div onClickCapture={event => {
            // Quotas and editable pickers stay in their existing popovers.
            // Close an open drawer before showing one of those controls.
            if (!glass || !panels || !(event.target instanceof Element)) return
            const button = event.target.closest('button')
            if (button && !button.hasAttribute('data-panel-trigger') && event.currentTarget.contains(button)) {
                panels.close()
            }
        }} className="chat-composer-status flex min-w-0 flex-wrap items-baseline has-[.composer-collaboration]:items-center justify-between gap-x-2 gap-y-1 px-2 pb-1">
            <StatusGroup floating={props.floating}
                className="flex min-w-0 max-w-full flex-wrap items-baseline gap-2">
                {props.hideConnectionStatus ? null : connectionStatus.hasPendingRequests && props.onPendingRequestClick ? (
                    pendingRequests.length === 1 || grouped ? (
                        <ControlButton
                            {...questionToggle}
                            data-testid="pending-request-toggle"
                            type="button"
                            data-glass-flat
                            className="chat-pending-action flex shrink-0 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)]"
                            aria-label={singleLabel}
                            title={singleLabel}
                            onClick={questionToggle?.onClick ?? (() => props.onPendingRequestClick?.(pendingRequests[0]!.id))}
                        >
                            <span
                                aria-hidden="true"
                                className={`h-2 w-2 rounded-full ${connectionStatus.dotColor} ${connectionStatus.isPulsing ? 'animate-pulse' : ''}`}
                            />
                            <span className={`chat-status-label whitespace-nowrap text-[0.8125rem] ${connectionStatus.color}`}>
                                {grouped ? (
                                    <>
                                        <span>{shortLabel}</span>
                                        <span className="shrink-0 tabular-nums"> · {pendingRequests.length}</span>
                                    </>
                                ) : shortLabel}
                            </span>
                            {questionToggle ? <StatusChevron /> : <span aria-hidden="true" className="text-[var(--app-hint)]">›</span>}
                        </ControlButton>
                    ) : (
                        <Popover.Root open={pendingMenuOpen} onOpenChange={setPendingMenuOpen}>
                            <Popover.Trigger asChild>
                                <ControlButton
                                    type="button"
                                    data-glass-flat
                                    className="chat-pending-action flex shrink-0 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)]"
                                    aria-label={connectionStatus.text}
                                    title={connectionStatus.text}
                                >
                                    <span
                                        aria-hidden="true"
                                        className={`h-2 w-2 rounded-full ${connectionStatus.dotColor} ${connectionStatus.isPulsing ? 'animate-pulse' : ''}`}
                                    />
                                    <span className={`whitespace-nowrap text-[0.8125rem] ${connectionStatus.color}`}>
                                        {connectionStatus.text}
                                    </span>
                                    <span aria-hidden="true" className="ml-0.5 text-[0.8125rem] leading-none text-[var(--app-hint)]">▾</span>
                                </ControlButton>
                            </Popover.Trigger>
                            <Popover.Portal>
                                <ChatPopoverContent
                                    side="top"
                                    align="start"
                                    alignOffset={-8}
                                    sideOffset={6}
                                    collisionPadding={12}
                                    className="glass-panel z-50 w-[calc(100vw-1.5rem)] rounded-md border border-[var(--app-border)] bg-[var(--app-bg)] p-1 shadow-lg sm:w-fit sm:min-w-[14rem] sm:max-w-[28rem]"
                                >
                                    <div className="flex max-h-[var(--radix-popover-content-available-height)] flex-col overflow-y-auto overscroll-contain rounded-[inherit]">
                                        {pendingRequests.map((request) => {
                                            const detail = getPendingRequestDetail(request)
                                            const label = answerLabel(request.id) ?? (request.kind === 'input'
                                                ? t('misc.inputRequired')
                                                : t('misc.permissionRequired'))
                                            const moreLabel = detail.moreCount > 0
                                                ? t('misc.moreQuestions', { count: detail.moreCount })
                                                : null
                                            const accessibleDetail = moreLabel
                                                ? `${detail.text} ${moreLabel}`
                                                : detail.text
                                            return (
                                                <ControlButton
                                                    key={request.id}
                                                    type="button"
                                                    aria-label={`${label} ${accessibleDetail}`}
                                                    title={accessibleDetail}
                                                    className="flex min-h-12 w-full min-w-0 items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-[0.8125rem] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--app-link)]"
                                                    onClick={() => {
                                                        setPendingMenuOpen(false)
                                                        props.onPendingRequestClick?.(request.id)
                                                    }}
                                                >
                                                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                                                        <span className="font-medium text-[var(--app-fg)]">
                                                            {label}
                                                        </span>
                                                        <span className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-[var(--app-hint)]">
                                                            <span className={`min-w-0 truncate ${request.kind === 'permission' ? 'font-mono' : ''}`}>
                                                                {detail.text}
                                                            </span>
                                                            {moreLabel ? (
                                                                <span className="shrink-0 whitespace-nowrap">{moreLabel}</span>
                                                            ) : null}
                                                        </span>
                                                    </span>
                                                    <span aria-hidden="true" className="shrink-0 text-base text-[var(--app-hint)]">›</span>
                                                </ControlButton>
                                            )
                                        })}
                                    </div>
                                </ChatPopoverContent>
                            </Popover.Portal>
                        </Popover.Root>
                    )
                ) : props.active ? (
                    <AgentQuotaStatus machineId={props.machineId} agentFlavor={props.agentFlavor} summary={glass && props.floating}>
                        {statusLabel}
                    </AgentQuotaStatus>
                ) : <span className="inline-flex items-center gap-1.5">{statusLabel}</span>}
            </StatusGroup>

            {glass && panels && <span ref={panels.registerQueueSlot} data-composer-pill="queue" className="chat-queue-slot" />}

            <StatusGroup floating={props.floating} className="ml-auto flex min-w-0 max-w-full flex-wrap items-baseline justify-end gap-2">
                {props.inputTranslation ? <InputTranslationChip {...props.inputTranslation} /> : null}
                {props.turnMeter ? <CodexTurnUsageButton state={props.agentState} thinking={props.thinking} />
                    : props.effortControl === null ? null : glass && panels?.hostControlsModel ? (
                    <ControlButton type="button" data-glass-flat data-panel-trigger="model" data-testid="host-model-trigger"
                        className="chat-effort-trigger" aria-controls={panels.modelId}
                        aria-expanded={panels.modelOpen && panels.modelSection === 'effort'}
                        title={t('composer.hostModelDetails')} aria-label={hostEffort ?? t('composer.effortDefault')}
                        onClick={() => panels.toggleModel('effort')}>
                        <span data-reasoning-status>{hostEffort ?? t('composer.defaultEffortShort')}</span>
                        <StatusChevron />
                    </ControlButton>
                ) : props.effortControl !== undefined ? props.effortControl : reasoningLabel ? (
                    <span data-reasoning-status className="whitespace-nowrap text-[0.8125rem] text-[var(--app-hint)]">
                        {locale !== 'en' && compactReasoningLabel === 'default' ? t('composer.effortDefault') : (
                            <>
                                <span className="sm:hidden">{compactReasoningLabel}</span>
                                <span className="hidden sm:inline">{reasoningLabel}</span>
                            </>
                        )}
                    </span>
                ) : null}
                {codexFastMode && !glass ? (
                    <span data-fast-status className="whitespace-nowrap text-[0.8125rem] text-[var(--app-hint)]">
                        fast
                    </span>
                ) : null}
                {props.collaborationControl ?? (collaborationModeLabel ? (
                    <span className="whitespace-nowrap text-[0.8125rem] text-[var(--app-link)]">
                        {collaborationModeLabel}
                    </span>
                ) : null)}
                {copilotAgentModeLabel ? (
                    <span className="whitespace-nowrap text-[0.8125rem] text-[var(--app-link)]">
                        {copilotAgentModeLabel}
                    </span>
                ) : null}
                {displayPermissionMode && (props.turnMeter || !panels?.hostControlsModel) ? (
                    <span className={`whitespace-nowrap text-[0.8125rem] ${permissionModeColor}`}>
                        {permissionModeLabel}
                    </span>
                ) : null}
            </StatusGroup>
        </div>
    )
}
