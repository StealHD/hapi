import { useLayoutEffect, useRef } from 'react'
import { GlassTabs, type GlassTabOption } from '@/components/liquid-glass/glass-tabs'
import { SettingsFieldLabel } from './SettingsPrimitives'
import '@/components/ui/glass-segments.css'

export function SettingsSegmentedControl<T extends string>(props: {
    label: string
    hideLabel?: boolean
    description?: string
    value: T
    paletteKey?: string
    options: readonly GlassTabOption<T>[]
    onChange: (value: T) => void
}) {
    const fieldRef = useRef<HTMLDivElement>(null)
    const focusedOption = useRef<HTMLElement | null>(null)

    useLayoutEffect(() => {
        if (focusedOption.current && !focusedOption.current.isConnected && document.activeElement === document.body) {
            fieldRef.current?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus({ preventScroll: true })
        }
        focusedOption.current = null
    }, [props.paletteKey, props.value])

    return (
        <div ref={fieldRef} className="px-4 py-3">
            <SettingsFieldLabel hidden={props.hideLabel} description={props.description}>{props.label}</SettingsFieldLabel>
            <GlassTabs
                // A palette change discards the lens's cached text colour before its next frame.
                key={props.paletteKey}
                aria-label={props.label}
                value={props.value}
                options={props.options}
                onValueChange={(value) => {
                    const active = document.activeElement
                    if (active instanceof HTMLElement && fieldRef.current?.contains(active)) focusedOption.current = active
                    props.onChange(value)
                }}
                size="lg"
                className="app-glass-segments settings-segments"
                highlightClassName="app-glass-selection"
            />
        </div>
    )
}
