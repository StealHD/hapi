import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type RefObject } from 'react'
import { ControlButton } from '@/components/ui/glass-controls'
import { useTranslation } from '@/lib/use-translation'
import { FastModeIcon, PersistentIcon } from './ComposerButtons'
import { ComposerControlFeedback } from './ComposerControlFeedback'
import { EffortParticles } from './EffortParticles'
import { ComposerPicker } from './ComposerPicker'
import { formatCodexReasoningEffortLabel } from './codexReasoningEffortOptions'
import './codex-model-controls.css'

// Keep the wire identifier intact. Use the same readable name in both panels.
export function codexPickerName(name: string) {
    const parts = /^gpt-(\d+(?:\.\d+)?)(?:-(astra|sol|terra|luna|codex))?$/i.exec(name)
    if (!parts) return name
    const family = parts[2]
    return 'GPT-' + parts[1] + (family ? ' ' + family[0].toUpperCase() + family.slice(1).toLowerCase() : '')
}

export function modelSliderLevels(options: readonly { value: string }[]) {
    return [...new Set(options.map(({ value }) => value.trim().toLowerCase())
        .filter(value => value && !['default', 'auto', 'persistent'].includes(value)))]
}

type Props = {
    anchor: RefObject<HTMLButtonElement | null>
    panel: RefObject<HTMLDivElement | null>
    name: string
    current?: string | null
    defaultLevel?: string | null
    missingEffort?: string
    options: readonly { value: string }[]
    previousLevel: RefObject<string | null>
    fast: boolean
    missingTier?: boolean
    disabled: boolean
    readOnly: boolean
    pending?: string
    onModels?: () => void
    onEffort?: (effort: string | null) => void
    onFast?: () => void
}

export function CodexModelControls(props: Props) {
    const { t } = useTranslation()
    const levels = modelSliderLevels(props.options)
    const tierLabel = props.missingTier ? t('misc.fastMode') + ' · ' + t('composer.unsynced') : t('misc.fastMode')
    const hasPersistent = props.options.some(option => option.value.toLowerCase() === 'persistent')
    const explicit = props.current && !/^(auto|default)$/i.test(props.current) ? props.current.toLowerCase() : null
    const current = explicit ?? props.defaultLevel?.toLowerCase()
    const persistent = current === 'persistent'
    const [drag, setDrag] = useState<{ level: string; offset: number } | null>(null)
    const [lockedHint, setLockedHint] = useState(false)
    const hintTimer = useRef<number | undefined>(undefined)
    useEffect(() => {
        if (!props.readOnly) setLockedHint(false)
        return () => window.clearTimeout(hintTimer.current)
    }, [props.readOnly])
    const explainLock = (event: PointerEvent) => {
        if (!event.isPrimary || event.button !== 0) return
        // A disabled native range does not reliably dispatch pointer events on iOS.
        // Its parent handles a tap or the start of a drag without changing the value.
        setLockedHint(true)
        window.clearTimeout(hintTimer.current)
        hintTimer.current = window.setTimeout(() => setLockedHint(false), 4000)
    }
    const range = useRef<HTMLInputElement>(null)
    const toggle = useRef<HTMLButtonElement>(null)
    const pointer = useRef<{ id: number; start: number; fromSwitch: boolean; moved: boolean } | null>(null)
    const draggedSwitch = useRef(false)
    const disabled = props.disabled || props.readOnly || !props.onEffort
    const restore = [props.previousLevel.current, props.defaultLevel]
        .find((level): level is string => !!level && levels.includes(level))
    const value = drag === null || disabled ? current : drag.level
    const orbit = value === 'persistent'
    const effect = orbit ? 'persistent' : value === 'ultra' ? 'ultra' : undefined
    const modelName = codexPickerName(props.name)
    const label = orbit ? t('composer.persistentTitle')
        : value ? formatCodexReasoningEffortLabel(value) : props.missingEffort ?? t('composer.effortAuto')
    const selected = levels.indexOf(value === 'persistent' ? restore ?? '' : value ?? '')
    const steps = Math.max(1, levels.length - 1)
    const position = Math.max(0, selected) / steps
    const choose = (next: string | null) => {
        if (disabled || next === current || (next === null && !explicit)) return
        if (next === 'persistent') {
            if (!hasPersistent) return
            props.previousLevel.current = current && levels.includes(current) ? current : null
        } else if (next && !levels.includes(next)) return
        props.onEffort?.(next)
    }
    const reset = t('composer.resetEffort')
    const rangeDisabled = disabled || levels.length < 2
    // The native range remains a finite-level control. A captured gesture
    // can continue across the gap to the separate Persistent switch.
    const atPoint = (x: number) => {
        const box = range.current!.getBoundingClientRect()
        const last = box.right - 13
        const ratio = (x - box.left - 13) / Math.max(1, box.width - 26)
        const index = Math.round(Math.max(0, Math.min(1, ratio)) * steps)
        if (hasPersistent && x > last) {
            const target = toggle.current!.getBoundingClientRect()
            const center = target.left + target.width / 2
            if (x >= (last + center) / 2) return { level: 'persistent', offset: 0 }
            return { level: levels[index]!, offset: x - last }
        }
        return { level: levels[index]!, offset: 0 }
    }
    const begin = (event: PointerEvent<HTMLInputElement | HTMLButtonElement>) => {
        if (rangeDisabled || !event.isPrimary || event.button !== 0 || pointer.current) return
        const fromSwitch = event.currentTarget === toggle.current
        draggedSwitch.current = false
        // Keep native click/keyboard semantics on the switch. WebKit's
        // range thumb, on the other hand, would take over the gesture.
        if (!fromSwitch) event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        pointer.current = { id: event.pointerId, start: event.clientX, fromSwitch, moved: false }
        if (!fromSwitch) setDrag(atPoint(event.clientX))
    }
    const cancel = (event: PointerEvent) => {
        if (pointer.current?.id !== event.pointerId) return
        pointer.current = null
        setDrag(null)
    }
    const move = (event: PointerEvent) => {
        const gesture = pointer.current
        if (!gesture || gesture.id !== event.pointerId || rangeDisabled) return
        if (gesture.fromSwitch && !gesture.moved && Math.abs(event.clientX - gesture.start) < 5) return
        gesture.moved = true
        setDrag(atPoint(event.clientX))
    }
    const finish = (event: PointerEvent) => {
        const gesture = pointer.current
        if (!gesture || gesture.id !== event.pointerId) return
        cancel(event)
        if (gesture.fromSwitch && !gesture.moved) return
        draggedSwitch.current = gesture.fromSwitch
        if (!rangeDisabled) choose(atPoint(event.clientX).level)
    }
    return (
        <ComposerPicker anchor={props.anchor} panel={props.panel} section="modelQuick" label={t('misc.model')}>
            <div className="codex-model-controls" data-level={value} data-readonly={props.readOnly || undefined}
                onPointerDown={props.readOnly ? explainLock : undefined}>
                {props.readOnly && lockedHint && (
                    <div className="codex-locked-hint" role="status">{t('composer.modelLocked')}</div>
                )}
                <div className="codex-model-top">
                    {props.pending && <ComposerControlFeedback pending={props.pending} />}
                    <ControlButton type="button" role={props.missingTier ? undefined : 'switch'} aria-label={tierLabel}
                        title={props.missingTier ? tierLabel : undefined}
                        aria-checked={props.missingTier ? undefined : props.fast} className="codex-glass-action" disabled={props.readOnly || props.disabled || !props.onFast}
                        onMouseDown={e => e.preventDefault()} onClick={props.onFast}>
                        <FastModeIcon active={props.fast} unknown={props.missingTier} />
                    </ControlButton>
                    <div className="codex-model-center">
                        <strong aria-live="polite">{label}</strong>
                        <ControlButton type="button" className="codex-model-link"
                            aria-label={orbit ? modelName + ' · ' + t('composer.persistentQuota') : undefined}
                            onMouseDown={e => e.preventDefault()}
                            disabled={!props.onModels || props.disabled || props.readOnly} onClick={props.onModels}>
                            <span>{orbit ? t('composer.persistentQuota') : modelName}</span>
                            {props.readOnly ? <svg viewBox="0 0 16 16" aria-label={t('composer.settingsOnMac')}><rect x="3" y="7" width="10" height="7" rx="2" /><path d="M5 7V5a3 3 0 0 1 6 0v2" /></svg>
                                : orbit ? null : <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>}
                        </ControlButton>
                    </div>
                    <ControlButton type="button" aria-label={reset} title={reset} className="codex-glass-action"
                        data-unavailable={!explicit || !props.defaultLevel || undefined}
                        disabled={disabled || !explicit || !props.defaultLevel} onMouseDown={e => e.preventDefault()}
                        onClick={() => choose(null)}>
                        <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M3 4v6h6M3.8 9a9 9 0 1 1 1 8" />
                        </svg>
                    </ControlButton>
                </div>
                <div className="codex-model-bottom" onPointerMove={move} onPointerUp={finish}
                    onPointerCancel={cancel} onLostPointerCapture={cancel}>
                    <div className="codex-effort-range" aria-disabled={rangeDisabled}
                        style={{ '--effort-position': position, '--effort-offset': (drag?.offset ?? 0) + 'px' } as CSSProperties}>
                        <div className="codex-effort-track" aria-hidden="true">
                            {selected >= 0 && !effect && <div className="codex-effort-fill" />}
                            {effect
                                ? <EffortParticles effect={effect} fast={props.fast} />
                                : levels.map((level, index) => <i key={level} data-passed={index < selected || undefined} />)}
                            {selected >= 0 && !orbit && <span className="codex-effort-thumb" />}
                        </div>
                        <input ref={range} type="range" min={0} max={steps} step={1} value={Math.max(0, selected)}
                            disabled={rangeDisabled} aria-label={t('misc.effort')} aria-valuetext={label}
                            onKeyDown={event => {
                                if (event.key.startsWith('Arrow') || ['Home', 'End'].includes(event.key)) event.stopPropagation()
                            }}
                            onPointerDown={begin}
                            onChange={event => {
                                const next = levels[Number(event.currentTarget.value)]
                                if (pointer.current === null && next) choose(next)
                            }} />
                    </div>
                    <ControlButton ref={toggle} type="button" role="switch" className="codex-persistent" aria-label={t('composer.persistent')}
                        aria-checked={persistent} disabled={disabled || !hasPersistent || (persistent && !restore)}
                        title={t('composer.persistent')} onMouseDown={e => e.preventDefault()}
                        onPointerDown={begin}
                        onClick={event => {
                            // Pointer capture can synthesize a click after dragging off the switch.
                            if (event.detail && draggedSwitch.current) return
                            choose(persistent ? restore ?? null : 'persistent')
                        }}>
                        <PersistentIcon />
                    </ControlButton>
                </div>
            </div>
        </ComposerPicker>
    )
}
