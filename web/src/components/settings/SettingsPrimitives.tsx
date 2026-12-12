import { ControlButton } from '@/components/ui/glass-controls'
import type { ReactNode } from 'react'
import { GlassTabs } from '@/components/liquid-glass/glass-tabs'
import { GlassToggle } from './GlassToggle'
import '@/components/ui/glass-segments.css'
import './settings-surfaces.css'

export function SettingsFieldLabel(props: { children: ReactNode; hidden?: boolean; description?: string }) {
    if (props.hidden) return null
    if (!props.description) return <div className="mb-2 text-sm font-medium text-[var(--app-fg)]">{props.children}</div>
    return (
        <div className="mb-2">
            <div className="text-sm font-medium text-[var(--app-fg)]">{props.children}</div>
            <div className="mt-0.5 text-xs leading-snug text-[var(--app-hint)]">{props.description}</div>
        </div>
    )
}

export function ChevronRightIcon(props: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={props.className} aria-hidden="true">
            <path d="m9 18 6-6-6-6" />
        </svg>
    )
}

export function CheckIcon(props: { className?: string }) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={props.className} aria-hidden="true">
            <path d="m20 6-11 11-5-5" />
        </svg>
    )
}

export function SettingsPageContent(props: { description?: string; children: ReactNode }) {
    return (
        <div className="mx-auto w-full max-w-[720px] space-y-6 px-4 py-5 lg:px-6 lg:py-6">
            {props.description ? <p className="px-1 text-sm leading-relaxed text-[var(--app-hint)]">{props.description}</p> : null}
            {props.children}
        </div>
    )
}

export function SettingsSection(props: { title?: string; description?: string; children: ReactNode }) {
    return (
        <section>
            {props.title ? <h2 className="mb-2 px-1 text-sm font-semibold text-[var(--app-fg)]">{props.title}</h2> : null}
            {props.description ? <p className="mb-2 px-1 text-sm text-[var(--app-hint)]">{props.description}</p> : null}
            <div className="settings-group">
                {props.children}
            </div>
        </section>
    )
}

export function SettingsRow(props: { label: string; description?: string; trailing?: ReactNode; children?: ReactNode; disabled?: boolean }) {
    return (
        <div
            aria-disabled={props.disabled || undefined}
            className={`flex min-h-12 items-center justify-between gap-3 px-4 py-3 ${props.disabled ? 'cursor-not-allowed opacity-50' : ''}`}
        >
            <div className="min-w-0">
                <div className="text-sm font-medium text-[var(--app-fg)]">{props.label}</div>
                {props.description ? <div className="mt-0.5 text-xs leading-snug text-[var(--app-hint)]">{props.description}</div> : null}
                {props.children}
            </div>
            {props.trailing ? <div className="shrink-0">{props.trailing}</div> : null}
        </div>
    )
}

export function SettingsSwitch(props: { label: string; description?: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean }) {
    return (
        <SettingsRow label={props.label} description={props.description} disabled={props.disabled} trailing={
            <GlassToggle label={props.label} checked={props.checked} disabled={props.disabled} onChange={props.onChange} />
        } />
    )
}

export function SettingsChoiceGroup<T extends string | number>(props: {
    label: string
    description?: string
    hideLabel?: boolean
    value: T
    options: ReadonlyArray<{ value: T; label: string; description?: string }>
    onChange: (value: T) => void
    columns?: 2 | 3 | 4 | 5 | 6
    children?: ReactNode
}) {
    const segmented = props.options.length >= 2
        && props.options.length <= 5
        && !props.options.some((option) => option.description)
    const columns = props.columns === 6
        ? 'grid-cols-6'
        : props.columns === 5
            ? 'grid-cols-5'
            : props.columns === 4
                ? 'grid-cols-2 sm:grid-cols-4'
                : props.columns === 3
                    ? 'grid-cols-3'
                    : 'grid-cols-2'
    return (
        <div className={`${props.columns === 6 ? 'px-1 sm:px-3' : 'px-3'} py-3`}>
            <SettingsFieldLabel hidden={props.hideLabel} description={props.description}>{props.label}</SettingsFieldLabel>
            {segmented ? (
                <GlassTabs
                    aria-label={props.label}
                    value={String(props.value)}
                    options={props.options.map((option) => ({ value: String(option.value), label: option.label }))}
                    onValueChange={(value) => {
                        const selected = props.options.find((option) => String(option.value) === value)
                        if (selected) props.onChange(selected.value)
                    }}
                    className="app-glass-segments settings-segments"
                    highlightClassName="app-glass-selection"
                />
            ) : (
                <div role="radiogroup" aria-label={props.label} className={`grid ${columns} ${props.columns === 6 ? 'gap-px sm:gap-1' : 'gap-2'}`}>
                    {props.options.map((option) => {
                        const selected = props.value === option.value
                        return (
                            <ControlButton
                                key={String(option.value)}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                onClick={() => props.onChange(option.value)}
                                data-glass-flat=""
                                className={`settings-choice min-w-0 ${props.columns === 6 ? 'px-0 text-xs tracking-tight sm:text-sm sm:tracking-normal' : 'px-2 text-sm'} py-2 text-center`}
                            >
                                <span className="block truncate font-medium">{option.label}</span>
                                {option.description ? <span className="mt-0.5 block text-xs text-[var(--app-hint)]">{option.description}</span> : null}
                            </ControlButton>
                        )
                    })}
                </div>
            )}
            {props.children}
        </div>
    )
}

export function SettingsLinkRow(props: { label: string; value?: string; description?: string; onClick: () => void }) {
    return (
        <ControlButton type="button" onClick={props.onClick} data-glass-flat="" className="settings-action flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left">
            <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-[var(--app-fg)]">{props.label}</span>
                {props.description ? <span className="mt-0.5 block text-xs text-[var(--app-hint)]">{props.description}</span> : null}
            </span>
            {props.value ? <span className="max-w-[45%] truncate text-sm text-[var(--app-hint)]">{props.value}</span> : null}
            <ChevronRightIcon className="h-4 w-4 shrink-0 text-[var(--app-hint)]" />
        </ControlButton>
    )
}
