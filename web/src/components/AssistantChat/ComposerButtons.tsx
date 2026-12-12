import { ControlButton } from '@/components/ui/glass-controls'
import '../chat-chrome.css'
import * as Popover from '@radix-ui/react-popover'
import { createPortal } from 'react-dom'
import { useStandaloneDisplayMode } from '@/hooks/useStandaloneDisplayMode'
import { ComposerPrimitive, useAui } from '@assistant-ui/react'
import type { ConversationStatus } from '@/realtime/types'
import { useTranslation } from '@/lib/use-translation'
import type { PermissionModeTone } from '@hapi/protocol'
import { PlusIcon, ScheduleIcon } from '@/components/icons'
import { ContextRing, ContextUsageButton, type ContextUsage } from './ContextUsage'
import { AttachmentPicker } from './AttachmentPicker'
import { ScheduleTimePicker } from './ScheduleTimePicker'
import type { PendingSchedule } from './ScheduleTimePicker'
import { useFue } from '@/lib/use-fue'
import { FueCallout, FueDot } from '@/components/Fue'
import { Children, isValidElement, useCallback, useRef, useState, type ReactElement, type ReactNode, type Ref, type RefObject } from 'react'
import { useComposerToolbarLayout, type ComposerToolbarItemId, type ComposerToolbarLayout } from '@/hooks/useComposerToolbarLayout'
import { useNarrowViewport } from '@/hooks/useNarrowViewport'
import type { ComposerSendIntent } from '@/lib/messageDelivery'
import { formatChatShortcut } from '@/lib/chatShortcuts'

function ToolbarItemSlot(props: { item: ComposerToolbarItemId; children: ReactNode }) {
    return <>{props.children}</>
}

type ToolMenu = {
    anchor: RefObject<HTMLButtonElement | null>
    open: boolean
    setOpen: (open: boolean) => void
    active: boolean
    groupSettings: boolean
}

const secondaryTools = new Set<ComposerToolbarItemId>(['terminal', 'schedule'])

const compactTools = new Set<ComposerToolbarItemId>(['settings', 'fast', 'switch', 'voiceMic'])

function OrderedToolbarItems(props: { layout: ComposerToolbarLayout; children: ReactNode; menu?: ToolMenu }) {
    const { t } = useTranslation()
    const slots = Children.toArray(props.children).filter(
        (child): child is ReactElement<{ item: ComposerToolbarItemId; children: ReactNode }> => isValidElement(child),
    )
    const slotsByItem = new Map(slots.map((slot) => [slot.props.item, slot]))
    const items = [...props.layout.left, ...props.layout.right]
    const menu = props.menu
    const inMenu = (item: ComposerToolbarItemId) => menu && (secondaryTools.has(item) || (menu.groupSettings && compactTools.has(item)))
    const renderItems = (group: ComposerToolbarItemId[]) => group.map((item) => {
        const slot = slotsByItem.get(item)
        if (!slot || slot.props.children == null || inMenu(item)) return null
        return <div key={item} data-composer-item={item} className="shrink-0">{slot}</div>
    })
    const more = menu && items.filter(item => inMenu(item) && slotsByItem.get(item)?.props.children != null)

    return (
        <>
            {props.layout.mode === 'split' ? (
                <>{renderItems(props.layout.left)}<span className="flex-1" aria-hidden="true" />{renderItems(props.layout.right)}</>
            ) : renderItems(items)}
            {menu && more?.length ? (
                <Popover.Root open={menu.open} onOpenChange={menu.setOpen}>
                    <Popover.Trigger asChild>
                        <ControlButton
                            type="button"
                            ref={menu.anchor}
                            aria-label={t('composer.moreTools')}
                            title={t('composer.moreTools')}
                            className="chat-tools-trigger relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
                            data-active={menu.active || undefined}
                        >
                            <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                <circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" />
                            </svg>
                        </ControlButton>
                    </Popover.Trigger>
                    <Popover.Portal>
                        <Popover.Content
                            side="top" sideOffset={8} collisionPadding={12}
                            aria-label={t('composer.moreTools')}
                            className="glass-panel glass-surface chat-tools-panel rounded-[22px] z-[72] animate-menu-pop"
                        >
                            {more.map(item => slotsByItem.get(item))}
                        </Popover.Content>
                    </Popover.Portal>
                </Popover.Root>
            ) : null}
        </>
    )
}

export function getComposerToolbarJustifyContent(
    mode: ComposerToolbarLayout['mode'],
): 'safe center' | 'safe end' | 'flex-start' {
    return mode === 'center'
        ? 'safe center'
        : mode === 'right'
            ? 'safe end'
            : 'flex-start'
}

function ChevronIcon() {
    return <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M2.5 3.75L5 6.25L7.5 3.75" /></svg>
}

function VoiceAssistantIcon(props: { size?: number }) {
    const size = props.size ?? 18
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            {/* 三条声波线，代表语音助手的输出 */}
            <path d="M12 6v12" />
            <path d="M8 9v6" />
            <path d="M16 9v6" />
            <path d="M4 11v2" />
            <path d="M20 11v2" />
        </svg>
    )
}

/**
 * Primary composer control fills the collapsed card height (Quest / touch).
 * Empty → giant voice/dictate; draft → giant Send. Draft voice stays a
 * compact toolbar circle (no width stolen from the text column).
 * Expanded editor: stay compact — fill-height would become a full-shell strip.
 */
export function isComposerPrimaryFillHeight(args: {
    canSend: boolean
    voiceEnabled: boolean
    voiceStatus: ConversationStatus
    routesToScratchlist?: boolean
    expanded?: boolean
}): boolean {
    if (args.expanded) return false
    if (args.voiceStatus === 'connecting' || args.voiceStatus === 'connected') return true
    if (args.routesToScratchlist) return true
    if (args.canSend) return true
    if (args.voiceEnabled) return true
    // Disabled grey Send when empty + voice off — still fill so layout does not jump.
    return true
}

/**
 * When draft steals the primary for Send, keep voice/dictate reachable via the
 * compact toolbar DictationButton (under the text — does not eat composer width).
 */
export function shouldShowDraftVoiceButton(args: {
    canSend: boolean
    voiceEnabled: boolean
    voiceStatus: ConversationStatus
    /** Mirror UnifiedButton: scratchlist routing owns Send; do not start voice. */
    routesToScratchlist?: boolean
}): boolean {
    if (!args.canSend || !args.voiceEnabled) return false
    if (args.routesToScratchlist) return false
    if (args.voiceStatus === 'connecting' || args.voiceStatus === 'connected') return false
    return true
}

export function unifiedButtonSizeClass(fillHeight: boolean): string {
    // Fill the composer card column: fixed width, stretch height, soft square.
    // Compact remains for isolated toolbar previews / legacy callers.
    return fillHeight
        ? 'h-full min-h-14 w-16 self-stretch rounded-none rounded-r-[20px]'
        : 'h-8 w-8 rounded-full'
}

export function draftVoiceCompanionSizeClass(): string {
    return 'h-full min-h-14 w-12 self-stretch rounded-none'
}

function SpeakerIcon(props: { muted?: boolean }) {
    if (props.muted) {
        // Speaker with X (muted)
        return (
            <svg
                xmlns="http://www.w3.org/2000/svg"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <line x1="22" y1="9" x2="16" y2="15" />
                <line x1="16" y1="9" x2="22" y2="15" />
            </svg>
        )
    }

    // Speaker with sound waves
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
            <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
            <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
        </svg>
    )
}

function SettingsIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
    )
}

function SwitchToRemoteIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <rect x="5" y="2" width="14" height="20" rx="2" ry="2" />
            <line x1="12" y1="18" x2="12.01" y2="18" />
        </svg>
    )
}

function TerminalIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <rect x="3" y="4" width="18" height="16" rx="2" ry="2" />
            <polyline points="7 9 10 12 7 15" />
            <line x1="12" y1="15" x2="17" y2="15" />
        </svg>
    )
}

function PermissionIcon() {
    return (
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 2.5 21 6v5.2c0 5.1-3.3 8.3-9 10.3-5.7-2-9-5.2-9-10.3V6Z" />
            <path d="M12 7.5V12m0 3.5v.15" />
        </svg>
    )
}

function FastModeIcon() {
    return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
            <path d="M7 1h5L9 6h4.4a.6.6 0 0 1 .45 1L6 15.2c-.45.48-1.2.07-1-.56L6.5 10H2.6a.7.7 0 0 1-.6-1.05Z" />
        </svg>
    )
}

function ComposerExpandIcon(props: { expanded: boolean }) {
    return props.expanded ? (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M8 3v5H3" />
            <path d="m3 3 5 5" />
            <path d="M16 3v5h5" />
            <path d="m21 3-5 5" />
            <path d="M8 21v-5H3" />
            <path d="m3 21 5-5" />
            <path d="M16 21v-5h5" />
            <path d="m21 21-5-5" />
        </svg>
    ) : (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M8 3H3v5" />
            <path d="m3 3 5 5" />
            <path d="M16 3h5v5" />
            <path d="m21 3-5 5" />
            <path d="M8 21H3v-5" />
            <path d="m3 21 5-5" />
            <path d="M16 21h5v-5" />
            <path d="m21 21-5-5" />
        </svg>
    )
}

export function ComposerExpandButton(props: {
    expanded: boolean
    onToggle: () => void
}) {
    const { t } = useTranslation()
    const label = props.expanded ? t('composer.collapse') : t('composer.expand')

    return (
        <ControlButton
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={props.expanded}
            className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors ${
                props.expanded
                    ? 'bg-[var(--app-bg)] text-[var(--app-link)]'
                    : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
            }`}
            onClick={props.onToggle}
        >
            <ComposerExpandIcon expanded={props.expanded} />
        </ControlButton>
    )
}

function AbortIcon(props: { spinning: boolean }) {
    if (props.spinning) {
        return (
            <svg
                className="animate-spin"
                xmlns="http://www.w3.org/2000/svg"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
            >
                <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
                <path d="M12 2a10 10 0 0 1 10 10" strokeOpacity="0.75" />
            </svg>
        )
    }

    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 16 16"
            fill="currentColor"
        >
            <path d="M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm4-2.5a.5.5 0 0 1 .5-.5h4a.5.5 0 0 1 .5.5v4a.5.5 0 0 1-.5.5h-4a.5.5 0 0 1-.5-.5v-4Z" />
        </svg>
    )
}

function SendIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <line x1="12" y1="19" x2="12" y2="5" />
            <polyline points="5 12 12 5 19 12" />
        </svg>
    )
}

function ScratchlistToggleIcon() {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width="18"
            height="18"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <g transform="translate(0.5 -0.5)">
                <path d="M3.5 2.5h6L12.5 5.5v8a1 1 0 0 1-1 1h-8a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z" />
                <path d="M9.5 2.5v3h3M5 8.5h6M5 11h4" />
            </g>
        </svg>
    )
}

export function ComposerToolbarItemPreview(props: { item: ComposerToolbarItemId; label: string }) {
    const icon = (() => {
        switch (props.item) {
            case 'attachment': return <PlusIcon className="size-[22px]" />
            case 'permission': return <PermissionIcon />
            case 'context': return <ContextRing percent={null} />
            case 'settings': return <SettingsIcon />
            case 'expand': return <ComposerExpandIcon expanded={false} />
            case 'terminal': return <TerminalIcon />
            case 'abort': return <AbortIcon spinning={false} />
            case 'switch': return <SwitchToRemoteIcon />
            case 'voiceMic': return <SpeakerIcon />
            case 'scratchlist': return <ScratchlistToggleIcon />
            case 'schedule': return <ScheduleIcon className="h-[18px] w-[18px]" />
            case 'fast': return <span className="text-xs font-medium">{props.label}</span>
            case 'effort':
                return <span className="max-w-24 truncate text-xs font-medium">{props.label}</span>
            case 'model':
                return <><span className="max-w-24 truncate text-xs font-medium">{props.label}</span><ChevronIcon /></>
        }
    })()
    const isTextControl = props.item === 'model' || props.item === 'effort' || props.item === 'fast'
    return (
        <span
            className={`flex h-8 items-center justify-center rounded-full text-[var(--app-fg)]/60 ${isTextControl ? 'gap-1 px-3' : 'w-8'}`}
            aria-hidden="true"
        >
            {icon}
        </span>
    )
}

export function ComposerSendButtonPreview() {
    return <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--app-button)] text-[var(--app-button-text)]" aria-hidden="true"><SendIcon /></span>
}

function useScratchlistAction(props: {
    scratchlistMode: boolean
    scratchlistCount: number
    shortcut?: string | null
    onScratchlistToggle?: () => void
    controlsDisabled?: boolean
}) {
    const { t } = useTranslation()
    const fue = useFue('scratchlist-toggle')
    const buttonRef = useRef<HTMLButtonElement>(null)
    const shortcut = props.shortcut ? formatChatShortcut(props.shortcut) : null
    const tooltip = t('scratchlist.toggleTooltip')
    const fueBody = t('scratchlist.fueBody')

    const showFueDot = fue.status !== 'acknowledged'
    // Counter and FUE dot are mutually exclusive (see FueDot doc comment).
    // Onboarding signal beats inventory signal: the user can't read the
    // counter as "you have N items" until they understand the feature.
    const showCounter = !showFueDot && props.scratchlistCount > 0

    return {
        button: (
            <ControlButton
                ref={buttonRef}
                type="button"
                aria-label={t('scratchlist.toggleAriaLabel')}
                title={shortcut ? t('composer.labelWithShortcut', { label: tooltip, shortcut }) : tooltip}
                aria-pressed={props.scratchlistMode ? true : false}
                disabled={props.controlsDisabled}
                onClick={() => {
                    fue.engage()
                    props.onScratchlistToggle?.()
                }}
                className={`relative flex h-8 w-8 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    props.scratchlistMode
                        ? 'bg-[var(--app-badge-warning-bg)] text-[var(--app-badge-warning-text)]'
                        : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                }`}
            >
                <ScratchlistToggleIcon />
                {showFueDot ? (
                    <FueDot
                        pulsing={fue.status === 'unseen'}
                        ariaLabel={t('fue.newFeatureDot')}
                    />
                ) : null}
                {showCounter ? (
                    <span
                        aria-hidden="true"
                        className="absolute -top-0.5 -right-0.5 min-w-[12px] h-3 px-[3px] flex items-center justify-center rounded-full bg-amber-500 text-white text-[8px] font-semibold leading-none tabular-nums shadow-sm"
                    >
                        {props.scratchlistCount > 99 ? '99+' : props.scratchlistCount}
                    </span>
                ) : null}
            </ControlButton>
        ),
        hint: fue.status === 'engaging' ? (
            <FueCallout
                title={t('scratchlist.fueTitle')}
                body={shortcut ? `${fueBody} ${t('scratchlist.fueShortcutHint', { shortcut })}` : fueBody}
                onDismiss={fue.dismiss}
                dismissLabel={t('fue.gotIt')}
                closeAriaLabel={t('fue.closeAriaLabel')}
                anchorRef={buttonRef}
            />
        ) : null,
    }
}

function useTerminalAction(props: {
    menu?: ToolMenu
    label: string
    onTerminal: () => void
    disabled: boolean
}) {
    const { t } = useTranslation()
    const fue = useFue('composer-terminal-to-agent')
    const buttonRef = useRef<HTMLButtonElement>(null)

    return {
        button: (
            <ControlButton
                ref={buttonRef}
                type="button"
                aria-label={props.label}
                title={props.label}
                className="relative flex h-8 w-8 items-center justify-center rounded-md text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => {
                    props.menu?.setOpen(false)
                    if (fue.status !== 'acknowledged') {
                        fue.engage()
                        return
                    }
                    props.onTerminal()
                }}
                disabled={props.disabled}
            >
                <TerminalIcon />
                {props.menu && <span>{props.label}</span>}
                {fue.status !== 'acknowledged' ? (
                    <FueDot
                        pulsing={fue.status === 'unseen'}
                        ariaLabel={t('fue.newFeatureDot')}
                    />
                ) : null}
            </ControlButton>
        ),
        hint: fue.status === 'engaging' ? (
            <FueCallout
                title={t('terminal.toAgent.fueTitle')}
                body={t('terminal.toAgent.fueBody')}
                onDismiss={() => {
                    fue.dismiss()
                    props.onTerminal()
                }}
                dismissLabel={t('fue.gotIt')}
                closeAriaLabel={t('fue.closeAriaLabel')}
                anchorRef={props.menu?.anchor ?? buttonRef}
            />
        ) : null,
    }
}

function StopIcon({ size = 14 }: { size?: number }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="currentColor"
        >
            <rect x="6" y="6" width="12" height="12" rx="2" />
        </svg>
    )
}

function LoadingIcon() {
    return (
        <svg
            className="animate-spin"
            xmlns="http://www.w3.org/2000/svg"
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
        >
            <circle cx="12" cy="12" r="10" strokeOpacity="0.25" />
            <path d="M12 2a10 10 0 0 1 10 10" strokeOpacity="0.75" />
        </svg>
    )
}

export function UnifiedButton(props: {
    canSend: boolean
    hasDraft?: boolean
    phoneLayout?: boolean
    abort?: { onClick: () => void; disabled: boolean; pending: boolean }
    voiceStatus: ConversationStatus
    voiceEnabled: boolean
    dictationEnabled?: boolean
    /** When false, the dictation Send button is hidden (direct send not eligible). */
    dictationCanDirectSend?: boolean
    controlsDisabled: boolean
    onSend: (intent?: ComposerSendIntent) => void
    onVoiceToggle: () => void
    voiceLabel?: string
    /**
     * When true, stretch to the composer card height (beside input + toolbar).
     * Default true — Quest / touch need a full-height primary control.
     */
    fillHeight?: boolean
    /**
     * When true, the send button repaints amber and the aria-label
     * announces "Send to scratchlist" instead of "Send message". The
     * actual routing happens in SessionChat's wrapped onSend - the
     * button itself is content-agnostic.
     *
     * Caller MUST compute this from the actual routing decision (mode
     * AND no-pending-schedule). Attachments in scratchlist mode still
     * route to scratchlist. If the toggle is on but a pending schedule
     * would fall back to chat, the button must look like a normal chat send.
     */
    routesToScratchlist?: boolean
}) {
    const { t } = useTranslation()

    const isConnecting = props.voiceStatus === 'connecting'
    const isConnected = props.voiceStatus === 'connected'
    const isVoiceActive = isConnecting || isConnected
    const isDictation = props.dictationEnabled ?? false
    const canSend = props.canSend
    const hasDraft = props.hasDraft ?? canSend
    const abort = !isVoiceActive && !hasDraft ? props.abort : undefined
    const routesToScratchlist = props.routesToScratchlist ?? false
    const fillHeight = !props.phoneLayout && (props.fillHeight ?? true)
    const sizeClass = props.phoneLayout ? 'size-[44px] rounded-full' : unifiedButtonSizeClass(fillHeight)
    const activeClass = 'bg-[var(--app-button)] text-[var(--app-button-text)]'
    const iconSize = fillHeight ? 28 : 18

    const handleClick = () => {
        if (isVoiceActive) {
            props.onVoiceToggle() // Stop voice
        } else if (abort) {
            abort.onClick()
        } else if (canSend) {
            props.onSend('default') // Send message (or scratchlist add — wrapper decides)
        } else if (!hasDraft && props.voiceEnabled && !routesToScratchlist) {
            props.onVoiceToggle() // Start voice (suppressed in scratchlist mode)
        }
    }

    let icon: React.ReactNode
    let className: string
    let ariaLabel: string

    if (isConnecting) {
        icon = <LoadingIcon />
        className = activeClass
        ariaLabel = t('voice.connecting')
    } else if (isConnected) {
        icon = <StopIcon />
        className = activeClass
        ariaLabel = t(props.phoneLayout && isDictation ? 'composer.stopDictation' : 'composer.stop')
    } else if (abort) {
        icon = abort.pending ? <LoadingIcon /> : <StopIcon size={24} />
        className = activeClass
        ariaLabel = t(abort.pending ? 'composer.abortingTurn' : 'composer.abortTurn')
    } else if (routesToScratchlist) {
        // Amber send button - matches the scratchlist drawer accent.
        // Single visual signal carries the "this goes to the scratchlist"
        // contract; without it, the modal state is invisible to the user.
        icon = <SendIcon />
        className = 'bg-amber-500 text-white hover:bg-amber-600'
        ariaLabel = t('scratchlist.sendToScratchlist')
    } else if (hasDraft) {
        icon = <SendIcon />
        className = activeClass
        ariaLabel = t('composer.send')
    } else if (props.voiceEnabled) {
        icon = <VoiceAssistantIcon size={iconSize} />
        className = activeClass
        ariaLabel = props.voiceLabel ?? t('composer.voice')
    } else {
        icon = <SendIcon />
        className = 'bg-[var(--app-subtle-bg)] text-[var(--app-hint)]'
        ariaLabel = t('composer.send')
    }

    // When the submission routes to scratchlist the send button is the
    // only path that does anything useful, so it must be enabled whenever
    // there is text - we deliberately do NOT fall back to voice-toggle-on-
    // empty-text. (When attachments / schedule force a chat fallback the
    // normal chat-send disable rules apply.)
    const isDisabled = abort ? abort.disabled : props.controlsDisabled || (
        routesToScratchlist || (hasDraft && !isVoiceActive)
            ? !canSend
            : !canSend && !props.voiceEnabled && !isVoiceActive
    )

    return (
        <>
            <ControlButton
                type="button"
                onClick={handleClick}
                disabled={isDisabled}
                aria-label={ariaLabel}
                title={ariaLabel}
                data-testid="composer-unified-button"
                data-glass-flat
                data-size={fillHeight ? 'fill' : 'compact'}
                aria-busy={abort?.pending || undefined}
                className={`chat-composer-primary relative flex ${sizeClass} items-center justify-center transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
            >
                {icon}
            </ControlButton>
            {isDictation && isConnected && props.dictationCanDirectSend ? (
                // Explicit send action while dictation is connected: mouse/touch
                // users must be able to reach the session-bound stopAndSend path
                // (handleSend's dictation branch) without first stopping the
                // recording, or the transcript is only sendable via keyboard.
                <ControlButton
                    type="button"
                    onClick={() => props.onSend('default')}
                    disabled={props.controlsDisabled}
                    aria-label={t('composer.send')}
                    title={t('composer.send')}
                    className="chat-secondary-action ml-1 flex h-8 w-8 items-center justify-center self-center text-[var(--app-link)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                    <SendIcon />
                </ControlButton>
            ) : null}
        </>
    )
}

export function DictationButton(props: {
    /**
     * When false, hide. When true/omitted, show whenever a draft steals Send
     * from the primary (assistant voice and dictation modes).
     */
    enabled?: boolean
    canSend: boolean
    voiceEnabled: boolean
    voiceStatus: ConversationStatus
    controlsDisabled: boolean
    onVoiceToggle: () => void
    /** Override aria/title (dictate vs voice assistant). */
    voiceLabel?: string
    /** Flush companion beside fill-height Send (HappyComposer omitPrimary). */
    variant?: 'toolbar' | 'companion'
    routesToScratchlist?: boolean
}) {
    const { t } = useTranslation()
    if (props.enabled === false) return null
    if (!shouldShowDraftVoiceButton({
        canSend: props.canSend,
        voiceEnabled: props.voiceEnabled,
        voiceStatus: props.voiceStatus,
        routesToScratchlist: props.routesToScratchlist,
    })) return null

    const label = props.voiceLabel ?? t('composer.dictate')
    const companion = props.variant === 'companion'
    const iconSize = companion ? 24 : 18

    return (
        <ControlButton
            type="button"
            onClick={props.onVoiceToggle}
            disabled={props.controlsDisabled}
            aria-label={label}
            title={label}
            data-testid="composer-draft-voice-button"
            data-variant={companion ? 'companion' : 'toolbar'}
            className={
                companion
                    ? `flex ${draftVoiceCompanionSizeClass()} items-center justify-center bg-[var(--app-button)] text-[var(--app-button-text)] transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50`
                    : 'flex h-8 w-8 items-center justify-center rounded-md text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-50'
            }
        >
            <VoiceAssistantIcon size={iconSize} />
        </ControlButton>
    )
}

/**
 * Start every selected file immediately so inactive-session attachment handoff
 * can coalesce one multi-file selection into a single transfer.
 */
export async function addSelectedAttachments(
    addAttachment: (file: File) => Promise<void>,
    files: readonly File[],
): Promise<void> {
    await Promise.all(files.map(async (file) => {
        try {
            await addAttachment(file)
        } catch (error) {
            console.error('Error adding selected attachment:', error)
        }
    }))
}

export function ComposerButtons(props: {
    canSend: boolean
    controlsDisabled: boolean
    showSettingsButton: boolean
    settingsButtonRef?: Ref<HTMLButtonElement>
    settingsDisabled?: boolean
    onSettingsToggle: () => void
    expanded: boolean
    onExpandedToggle: () => void
    showTerminalButton: boolean
    terminalDisabled: boolean
    terminalLabel: string
    onTerminal: () => void
    showAbortButton: boolean
    abortDisabled: boolean
    isAborting: boolean
    onAbort: () => void
    showSwitchButton: boolean
    switchDisabled: boolean
    isSwitching: boolean
    onSwitch: () => void
    voiceEnabled: boolean
    dictationEnabled?: boolean
    /** When false, the dictation Send button is hidden (direct send not eligible). */
    dictationCanDirectSend?: boolean
    voiceStatus: ConversationStatus
    voiceLabel?: string
    voiceMicMuted?: boolean
    onVoiceToggle: () => void
    onVoiceMicToggle?: () => void
    onSend: (intent?: ComposerSendIntent) => void
    pendingSchedule?: PendingSchedule | null
    onSchedule?: (pending: PendingSchedule) => void
    onClearSchedule?: () => void
    // The backend rejects scheduled-send + attachment combinations (the per-CLI
    // upload directory is torn down before a mature emit could read the files).
    // The composer must surface that constraint at UI time so the user never
    // builds a submission the hub will reject — see hub/web/routes/messages.ts.
    hasAttachments?: boolean
    // SessionChat omits the attachment adapter when an inactive session cannot
    // resume. Keep the custom mobile picker disabled in that state instead of
    // accepting a file that assistant-ui cannot attach.
    attachmentsEnabled?: boolean
    permissionValueLabel?: string
    permissionTone?: PermissionModeTone
    permissionValueButtonRef?: Ref<HTMLButtonElement>
    permissionValueDisabled?: boolean
    permissionValueOpen?: boolean
    onPermissionValueToggle?: () => void
    modelValueLabel?: string
    modelValueButtonRef?: Ref<HTMLButtonElement>
    modelValueDisabled?: boolean
    modelValueOpen?: boolean
    onModelValueToggle?: () => void
    fastModeEnabled?: boolean
    fastModeDisabled?: boolean
    onFastModeToggle?: () => void
    contextUsage?: ContextUsage
    effortValueLabel?: string
    effortValueButtonRef?: Ref<HTMLButtonElement>
    effortValueDisabled?: boolean
    effortValueOpen?: boolean
    onEffortValueToggle?: () => void
    // Scratchlist drawer toggle. When `onScratchlistToggle` is provided, a
    // notepad icon appears next to the schedule-send icon. Click toggles
    // composer-send-routing between chat and scratchlist; SessionChat owns
    // the actual routing decision via its wrapped onSend.
    scratchlistMode?: boolean
    scratchlistCount?: number
    scratchlistShortcut?: string | null
    onScratchlistToggle?: () => void
    /**
     * When true, omit UnifiedButton — HappyComposer places it in a
     * full-height column beside the input + toolbar.
     */
    omitPrimaryButton?: boolean
}) {
    const { t } = useTranslation()
    const voiceLabel = props.voiceLabel ?? t(props.dictationEnabled ? 'composer.dictate' : 'composer.voice')
    const { layout } = useComposerToolbarLayout()
    const isNarrowViewport = useNarrowViewport()
    const visible = [...layout.left, ...layout.right]
    const groupSettings = Boolean(
        (props.permissionValueLabel && visible.includes('permission'))
        || (props.modelValueLabel && visible.includes('model'))
        || (props.effortValueLabel && visible.includes('effort'))
    )
    const permissionTitle = props.permissionValueLabel
        ? t('misc.permissionMode') + ' · ' + props.permissionValueLabel
        : undefined
    // Keep an entry to other settings when a previous mobile layout hid the gear.
    const effectiveLayout: ComposerToolbarLayout = isNarrowViewport && layout.hidden.includes('settings')
        ? {
            ...layout,
            hidden: layout.hidden.filter((item) => item !== 'settings'),
            left: [...layout.left, 'settings'],
        }
        : layout
    const isVoiceConnected = props.voiceStatus === 'connected'
    const [showSchedulePicker, setShowSchedulePicker] = useState(false)
    const scheduleButtonRef = useRef<HTMLButtonElement>(null)

    const standalone = useStandaloneDisplayMode()
    const moreRef = useRef<HTMLButtonElement>(null)
    const [moreOpen, setMoreOpen] = useState(false)
    const hasSchedule = props.pendingSchedule != null
    const menu = isNarrowViewport || standalone ? {
        groupSettings,
        anchor: moreRef,
        open: moreOpen,
        setOpen: (open: boolean) => {
            if (open) setShowSchedulePicker(false)
            setMoreOpen(open)
        },
        active: hasSchedule,
    } : undefined
    const showFastIndicator = menu?.groupSettings && props.fastModeEnabled
    const terminal = useTerminalAction({
        menu, label: props.terminalLabel, onTerminal: props.onTerminal, disabled: props.terminalDisabled,
    })
    const scratchlist = useScratchlistAction({
        scratchlistMode: props.scratchlistMode ?? false, scratchlistCount: props.scratchlistCount ?? 0,
        shortcut: props.scratchlistShortcut, onScratchlistToggle: props.onScratchlistToggle,
        controlsDisabled: props.controlsDisabled,
    })
    const hasAttachments = props.hasAttachments ?? false
    const attachmentsEnabled = props.attachmentsEnabled ?? true
    const toolbarJustifyContent = getComposerToolbarJustifyContent(layout.mode)
    const api = useAui()
    const handleAttachmentFiles = useCallback(async (files: readonly File[]) => {
        const composer = api.composer()
        await addSelectedAttachments((file) => composer.addAttachment(file), files)
    }, [api])

    return (
        <div className="composer-action-row flex shrink-0 items-center gap-1 px-2 pb-2">
            <div
                data-testid="composer-toolbar-items"
                data-composer-toolbar=""
                data-has-pickers={groupSettings || undefined}
                data-compact={menu ? true : undefined}
                className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                style={{ justifyContent: toolbarJustifyContent }}
            >
                <OrderedToolbarItems layout={effectiveLayout} menu={menu}>
                <ToolbarItemSlot item="attachment">
                {isNarrowViewport ? (
                    <AttachmentPicker
                        disabled={props.controlsDisabled || hasSchedule || !attachmentsEnabled}
                        onFilesSelected={handleAttachmentFiles}
                    />
                ) : (
                    <ComposerPrimitive.AddAttachment
                        data-glass-control="button"
                        aria-label={t('composer.attach')}
                        title={t('composer.attach')}
                        disabled={props.controlsDisabled || hasSchedule}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                        <PlusIcon className="size-[22px]" />
                    </ComposerPrimitive.AddAttachment>
                )}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="permission">
                {props.permissionValueLabel ? (
                    <ControlButton
                        ref={props.permissionValueButtonRef}
                        type="button"
                        aria-label={permissionTitle}
                        title={permissionTitle}
                        aria-expanded={props.permissionValueOpen}
                        className="composer-selector"
                        data-tone={props.permissionTone}
                        onClick={props.onPermissionValueToggle}
                        disabled={props.permissionValueDisabled}
                    >
                        <PermissionIcon />
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="context">
                {props.contextUsage ? <ContextUsageButton {...props.contextUsage} /> : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="settings">
                {props.showSettingsButton ? (
                    <ControlButton
                        ref={props.settingsButtonRef}
                        type="button"
                        aria-label={t('composer.settings')}
                        title={t('composer.settings')}
                        className="settings-button flex h-8 w-8 items-center justify-center rounded-md text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]"
                        onClick={() => {
                            menu?.setOpen(false)
                            props.onSettingsToggle()
                        }}
                        disabled={props.settingsDisabled ?? props.controlsDisabled}
                    >
                        <SettingsIcon />
                        {menu?.groupSettings && <span>{t('composer.settings')}</span>}
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="expand">
                {!menu || props.expanded ? (
                    <ComposerExpandButton expanded={props.expanded} onToggle={props.onExpandedToggle} />
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="fast">
                {props.onFastModeToggle ? (
                    <ControlButton
                        type="button"
                        aria-label={t('misc.fastMode')}
                        aria-pressed={props.fastModeEnabled}
                        title={t('misc.fastMode')}
                        disabled={props.fastModeDisabled ?? props.controlsDisabled}
                        onClick={() => {
                            menu?.setOpen(false)
                            props.onFastModeToggle?.()
                        }}
                        className="composer-selector"
                    >
                        <FastModeIcon />
                        <span>{menu?.groupSettings ? t('misc.fastMode') : t('misc.fastModeFast')}</span>
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="model">
                {props.modelValueLabel ? (
                    <ControlButton
                        ref={props.modelValueButtonRef}
                        type="button"
                        data-fast={showFastIndicator || undefined}
                        aria-label={props.modelValueLabel}
                        title={t('misc.model') + ' · ' + props.modelValueLabel}
                        className="composer-selector"
                        aria-expanded={props.modelValueOpen}
                        onClick={props.onModelValueToggle}
                        disabled={props.modelValueDisabled}
                    >
                        {showFastIndicator && <FastModeIcon />}
                        <span>{props.modelValueLabel}</span>
                        <ChevronIcon />
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="effort">
                {props.effortValueLabel ? (
                    <ControlButton
                        ref={props.effortValueButtonRef}
                        type="button"
                        aria-label={props.effortValueLabel}
                        title={t('misc.effort') + ' · ' + props.effortValueLabel}
                        className="composer-selector"
                        aria-expanded={props.effortValueOpen}
                        onClick={props.onEffortValueToggle}
                        disabled={props.effortValueDisabled}
                    >
                        <span>{props.effortValueLabel === t('composer.effortDefault')
                            ? t('newSession.model.default') : props.effortValueLabel}</span>
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="terminal">
                {props.showTerminalButton ? terminal.button : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="abort">
                {props.showAbortButton ? (
                    <ControlButton
                        type="button"
                        aria-label={t('composer.abort')}
                        title={t('composer.abort')}
                        disabled={props.abortDisabled}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={props.onAbort}
                    >
                        <AbortIcon spinning={props.isAborting} />
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="switch">
                {props.showSwitchButton ? (
                    <ControlButton
                        type="button"
                        aria-label={t('composer.switchRemote')}
                        title={t('composer.switchRemote')}
                        disabled={props.switchDisabled}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-[var(--app-link)] disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={() => {
                            menu?.setOpen(false)
                            props.onSwitch()
                        }}
                    >
                        <SwitchToRemoteIcon />
                        {menu?.groupSettings && <span>{t('composer.switchRemote')}</span>}
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="voiceMic">
                {isVoiceConnected && props.onVoiceMicToggle ? (
                    <ControlButton
                        type="button"
                        aria-label={props.voiceMicMuted ? t('voice.unmute') : t('voice.mute')}
                        title={props.voiceMicMuted ? t('voice.unmute') : t('voice.mute')}
                        className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors ${
                            props.voiceMicMuted
                                ? 'bg-[var(--app-subtle-bg)] text-[var(--app-fg)]'
                                : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                        }`}
                        onClick={() => {
                            menu?.setOpen(false)
                            props.onVoiceMicToggle?.()
                        }}
                    >
                        <SpeakerIcon muted={props.voiceMicMuted} />
                        {menu?.groupSettings && <span>{props.voiceMicMuted ? t('voice.unmute') : t('voice.mute')}</span>}
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>

                <ToolbarItemSlot item="scratchlist">
                {!menu && props.onScratchlistToggle ? scratchlist.button : null}
                </ToolbarItemSlot>

                {/* Schedule button — only shown when onSchedule handler is provided */}
                <ToolbarItemSlot item="schedule">
                {props.onSchedule ? (
                    <ControlButton
                        ref={scheduleButtonRef}
                        type="button"
                        aria-label={t('composer.scheduleSend')}
                        title={t('composer.scheduleSend')}
                        disabled={props.controlsDisabled || hasAttachments}
                        aria-pressed={hasSchedule}
                        onClick={() => {
                            menu?.setOpen(false)
                            if (hasSchedule && props.onClearSchedule) {
                                props.onClearSchedule()
                            } else {
                                setShowSchedulePicker((v) => !v)
                            }
                        }}
                        className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                            hasSchedule
                                ? 'bg-[var(--app-subtle-bg)] text-[var(--app-link)]'
                                : 'text-[var(--app-fg)]/60 hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)]'
                        }`}
                    >
                        <ScheduleIcon className="h-[18px] w-[18px]" />
                        {menu && <span>{t('composer.scheduleSend')}</span>}
                    </ControlButton>
                ) : null}
                </ToolbarItemSlot>
                </OrderedToolbarItems>
            </div>
            {props.showTerminalButton && terminal.hint}
            {!menu && props.onScratchlistToggle && scratchlist.hint}
            {props.onSchedule && showSchedulePicker && createPortal(
                <ScheduleTimePicker
                    anchorRef={menu?.anchor ?? scheduleButtonRef}
                    onSchedule={pending => {
                        props.onSchedule?.(pending)
                        setShowSchedulePicker(false)
                    }}
                    onClose={() => setShowSchedulePicker(false)}
                    pendingSchedule={props.pendingSchedule}
                />,
                document.body
            )}

            {/*
              Draft voice/dictate: compact circle in the toolbar row (under text).
              Primary column stays a single fill-height Send/voice control so we
              do not steal horizontal space from the composer.
            */}
            <DictationButton
                enabled={props.voiceEnabled}
                canSend={props.canSend}
                voiceEnabled={props.voiceEnabled}
                voiceStatus={props.voiceStatus}
                controlsDisabled={props.controlsDisabled}
                onVoiceToggle={props.onVoiceToggle}
                voiceLabel={voiceLabel}
                routesToScratchlist={
                    (props.scratchlistMode ?? false)
                    && props.pendingSchedule == null
                }
            />

            {props.omitPrimaryButton ? null : (
                <UnifiedButton
                    canSend={props.canSend}
                    voiceStatus={props.voiceStatus}
                    voiceEnabled={props.voiceEnabled}
                    dictationEnabled={props.dictationEnabled}
                    dictationCanDirectSend={props.dictationCanDirectSend}
                    controlsDisabled={props.controlsDisabled}
                    onSend={props.onSend}
                    onVoiceToggle={props.onVoiceToggle}
                    voiceLabel={voiceLabel}
                    fillHeight={false}
                    /*
                     * Derived, NOT raw scratchlistMode. Mirror SessionChat's
                     * shouldRouteToScratchlist: amber + "Send to scratchlist"
                     * whenever mode is on and there is no pending schedule.
                     * Attachments route to scratchlist too (hub upload adapter).
                     */
                    routesToScratchlist={
                        (props.scratchlistMode ?? false)
                        && props.pendingSchedule == null
                    }
                />
            )}
        </div>
    )
}
