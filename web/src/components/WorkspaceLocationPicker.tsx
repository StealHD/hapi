import { Select, SelectContent, SelectGroup, SelectGroupLabel, SelectItem, SelectItemIndicator, SelectTrigger } from '@ui-sdk/react/select'
import { Fragment, type ReactNode } from 'react'
import { CheckIcon } from '@/components/icons'
import './workspace-location-picker.css'

export type WorkspacePickerOption = {
    value: string
    label: string
    description?: string
    disabled?: boolean
    group?: string
}

export function groupPickerOptions(options: WorkspacePickerOption[]) {
    const groups = new Map<string, WorkspacePickerOption[]>()
    for (const option of options) {
        const key = option.group ?? ''
        const entries = groups.get(key)
        if (entries) entries.push(option)
        else groups.set(key, [option])
    }
    return [...groups]
}

// The SDK repositions the popover on rotation, but its scroll offset still
// belongs to the old height. Keep a pending keyboard choice ahead of selection.
function keepOptionVisible(menu: HTMLDivElement | null) {
    if (!menu || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
        const option = menu.querySelector('[role="option"]:focus') ?? menu.querySelector('[aria-selected="true"]')
        option?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
    observer.observe(menu)
    return () => observer.disconnect()
}

export function WorkspaceLocationPicker(props: {
    label: string
    icon?: ReactNode
    options: WorkspacePickerOption[]
    value: string | null
    onChange: (value: string) => void
    disabled?: boolean
    placeholder?: string
    detail?: string
    testId?: string
    inToolbar?: boolean
}) {
    const selected = props.options.find(option => option.value === props.value)
    const groups = groupPickerOptions(props.options)
    return (
        <Select<string> value={props.value} items={groups.flatMap(([, options]) => options)}
            presentation={props.inToolbar ? 'popover' : 'auto'} disabled={props.disabled || !props.options.length}
            onValueChange={value => { if (value !== null) props.onChange(value) }}>
            <SelectTrigger
                className={props.inToolbar ? 'workspace-picker-trigger glass-capsule glass-tap' : 'workspace-picker-trigger'}
                aria-label={props.label}
                data-testid={props.testId}
            >
                {props.icon && <span className="workspace-picker-symbol" aria-hidden="true">{props.icon}</span>}
                <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{selected?.label ?? props.placeholder}</span>
                    {props.detail && <span className="workspace-picker-path block truncate">{props.detail}</span>}
                </span>
                <svg className="workspace-picker-chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none">
                    <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </SelectTrigger>
            {/* Keep the menu outside scrollable form fields and closed disclosure panels. */}
            <SelectContent className="workspace-picker-menu glass-surface" aria-label={props.label}
                ref={props.inToolbar ? keepOptionVisible : undefined}
                container={typeof document === 'undefined' ? undefined : document.body}
                align="start" sideOffset={5} collisionPadding={10}>
                <div className="workspace-picker-sheet-title" aria-hidden="true">{props.label}</div>
                {groups.map(([group, options]) => {
                    const items = options.map(option => (
                        <SelectItem className="workspace-picker-option" key={option.value} value={option.value}
                            label={option.label} disabled={option.disabled}>
                            {props.icon && (
                                <span className="workspace-picker-symbol" aria-hidden="true">{props.icon}</span>
                            )}
                            <span className="min-w-0 flex-1">
                                <span className="block font-medium">{option.label}</span>
                                {option.description && <span className="workspace-picker-path block">{option.description}</span>}
                            </span>
                            <SelectItemIndicator className="shrink-0 text-[var(--app-accent)]" aria-hidden="true">
                                <CheckIcon className="size-4" />
                            </SelectItemIndicator>
                        </SelectItem>
                    ))
                    return group ? (
                        <SelectGroup key={group}>
                            <SelectGroupLabel className="workspace-picker-group">{group}</SelectGroupLabel>
                            {items}
                        </SelectGroup>
                    ) : <Fragment key={group}>{items}</Fragment>
                })}
            </SelectContent>
        </Select>
    )
}
