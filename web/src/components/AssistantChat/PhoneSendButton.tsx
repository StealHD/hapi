import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ScheduleIcon } from '@/components/icons'
import { GlassButton } from '@/components/liquid-glass/glass-button'
import { ControlButton } from '@/components/ui/glass-controls'
import { pwaHeaderLensOptics } from '@/components/ui/glass-optics'
import { useTranslation } from '@/lib/use-translation'
import { useComposerPicker } from './ComposerPanels'
import { ScheduleTimePicker, type PendingSchedule } from './ScheduleTimePicker'
import './phone-send.css'

export type PhoneSendOptions = {
    canSteer: boolean
    canSchedule: boolean
    pending: PendingSchedule | null
    onSchedule: (pending: PendingSchedule) => void
    onHold: () => void
}

// These are the final centres relative to Send. Hit testing uses the same
// positions even while the bubbles are in flight under pointer capture.
const actions = [
    { id: 'queue', x: -116, y: -6, label: 'composer.sendQueue', short: 'composer.queueShort' },
    { id: 'steer', x: -82, y: -82, label: 'composer.sendSteer', short: 'composer.steerShort' },
    { id: 'schedule', x: -6, y: -116, label: 'composer.scheduleSend', short: 'composer.scheduleShort' },
] as const
type Action = typeof actions[number]['id']
type Press = { id: number; x: number; y: number; timer: number; opened: boolean; moved: boolean }

function ActionIcon({ action }: { action: Action }) {
    if (action === 'schedule') return <ScheduleIcon aria-hidden="true" />
    return (
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            {action === 'steer' ? <path d="M4 20v-6a5 5 0 0 1 5-5h11m-5-5 5 5-5 5" />
                : <path d="M4 6h9M4 12h6M4 18h6m3-4 4-4 4 4m-4-4v10" />}
        </svg>
    )
}

export function PhoneSendButton({ options, onSend, className, children }: {
    options: PhoneSendOptions
    onSend: (intent: 'queue' | 'steer') => void
    className: string
    children: ReactNode
}) {
    const { t } = useTranslation()
    const button = useRef<HTMLButtonElement>(null)
    const fan = useRef<HTMLDivElement>(null)
    const panel = useComposerPicker('send')
    const [choosingTime, setChoosingTime] = useState(false)
    const [armed, setArmed] = useState<Action | null>(null)
    const press = useRef<Press | null>(null)
    const suppressClick = useRef(false)
    const visible = panel.visible && !choosingTime
    const enabled = { queue: !options.pending, steer: options.canSteer, schedule: options.canSchedule }
    const clearPress = () => {
        if (!press.current) return
        window.clearTimeout(press.current.timer)
        press.current = null
    }

    // Keep the menu out of the clipped toolbar and the height calculation of
    // the transcript. The keyboard can move the button after the hold begins.
    useLayoutEffect(() => {
        if (!visible) return
        const position = () => {
            const box = button.current?.getBoundingClientRect()
            if (!box || !fan.current) return
            fan.current.style.left = box.left + box.width / 2 + 'px'
            fan.current.style.top = box.top + box.height / 2 + 'px'
        }
        position()
        const viewport = window.visualViewport
        viewport?.addEventListener('resize', position)
        viewport?.addEventListener('scroll', position)
        window.addEventListener('resize', position)
        return () => {
            viewport?.removeEventListener('resize', position)
            viewport?.removeEventListener('scroll', position)
            window.removeEventListener('resize', position)
        }
    }, [visible])

    const { setOpen } = panel
    const cancel = () => {
        if (press.current) suppressClick.current = true
        clearPress()
        setArmed(null)
        setOpen(false)
    }
    useEffect(() => {
        const blur = () => {
            if (!press.current) return
            suppressClick.current = true
            clearPress()
            setArmed(null)
            setOpen(false)
        }
        window.addEventListener('blur', blur)
        return () => {
            window.removeEventListener('blur', blur)
            clearPress()
        }
    }, [setOpen])
    const openOptions = () => {
        if (!press.current) return
        press.current.opened = true
        suppressClick.current = true
        setArmed(null)
        setChoosingTime(false)
        setOpen(true)
        options.onHold()
    }
    const target = (x: number, y: number) => {
        const origin = fan.current?.getBoundingClientRect()
        if (!origin) return null
        const hit = actions.find(item => Math.hypot(x - origin.right - item.x, y - origin.bottom - item.y) <= 39)
        return hit && enabled[hit.id] ? hit.id : null
    }
    const choose = (action: Action) => {
        if (!panel.open || choosingTime || !enabled[action]) return
        if (action === 'schedule') setChoosingTime(true)
        else {
            setOpen(false)
            onSend(action)
        }
    }
    const label = t(panel.open ? 'button.close' : options.pending ? 'composer.scheduleSend' : 'composer.send')

    return <>
        <ControlButton type="button" ref={button} {...panel.triggerProps}
            className={className + ' phone-send'} data-testid="composer-unified-button" data-glass-flat data-size="compact"
            aria-label={label} aria-description={t('composer.sendHold')} title={t('composer.sendHold')}
            onPointerDown={event => {
                if (!event.isPrimary || event.button !== 0) return
                clearPress()
                suppressClick.current = false
                if (panel.open) return
                event.currentTarget.setPointerCapture(event.pointerId)
                press.current = { id: event.pointerId, x: event.clientX, y: event.clientY, opened: false, moved: false,
                    timer: window.setTimeout(openOptions, 450) }
            }}
            onPointerMove={event => {
                const start = press.current
                if (!start || start.id !== event.pointerId) return
                const distance = Math.hypot(event.clientX - start.x, event.clientY - start.y)
                if (!start.opened) {
                    if (distance > 10) cancel()
                    return
                }
                if (distance > 24) start.moved = true
                if (start.moved) setArmed(target(event.clientX, event.clientY))
            }}
            onPointerUp={event => {
                const start = press.current
                if (start?.id !== event.pointerId) return
                clearPress()
                if (!start.opened) {
                    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) suppressClick.current = true
                    return
                }
                // Recheck the release point and current permissions, never the last highlight.
                const action = start.moved && panel.open && !choosingTime ? target(event.clientX, event.clientY) : null
                if (action) choose(action)
                else cancel()
            }}
            onPointerCancel={cancel}
            onLostPointerCapture={event => {
                if (press.current?.id === event.pointerId) cancel()
            }}
            onContextMenu={event => event.preventDefault()}
            onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') suppressClick.current = false
            }}
            onClick={event => {
                // Touch compatibility clicks can arrive with zero detail after release.
                if (suppressClick.current) {
                    event.preventDefault()
                    return
                }
                if (panel.open) cancel()
                else onSend('queue')
            }}>
            <span className="phone-send-arrow">{children}</span>
            <span className="phone-send-close" aria-hidden="true" />
        </ControlButton>
        {panel.visible && panel.tray && choosingTime && options.canSchedule && createPortal(
            <ScheduleTimePicker anchorRef={button} panelProps={panel.panelProps}
                onSchedule={options.onSchedule} pendingSchedule={options.pending} onClose={() => setOpen(false)} />,
            panel.tray)}
        {visible && panel.tray?.parentElement && createPortal(
            <div ref={fan} {...panel.panelProps} role="dialog" aria-label={t('composer.sendOptions')}
                className="phone-send-fan" data-glass-skip="">
                <div className="phone-send-veil" aria-hidden="true" />
                {actions.map(({ id, x, y, label, short }, index) => (
                    <div key={id} className="phone-send-ray" data-action={id}
                        data-armed={armed === id && enabled[id] || undefined}
                        style={{ '--dx': x + 'px', '--dy': y + 'px', '--lag': index * 27 + 'ms',
                            '--angle': Math.atan2(y, x) + 'rad' } as CSSProperties}>
                        <GlassButton asChild size="xl" pull={false} tint={0.66} optics={pwaHeaderLensOptics}
                            className="w-16 !px-0" disabled={!enabled[id]} aria-label={t(label)}
                            tabIndex={-1} aria-pressed={armed === id && enabled[id]}>
                            <button type="button">
                                <span className="phone-send-caption">
                                    <ActionIcon action={id} />
                                    {t(short)}
                                </span>
                            </button>
                        </GlassButton>
                    </div>
                ))}
            </div>, panel.tray.parentElement)}
    </>
}
