import { createContext, useContext } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { SelectControl } from '@/components/ui/select-control'
import { WorkspaceLocationPicker, groupPickerOptions, type WorkspacePickerOption } from '@/components/WorkspaceLocationPicker'

export const ProjectFormContext = createContext(false)

export function SessionPicker(props: {
    label: string
    options: WorkspacePickerOption[]
    value: string
    onChange: (value: string) => void
    disabled?: boolean
    testId?: string
}) {
    const { t } = useTranslation()
    const workspace = useContext(ProjectFormContext)
    if (workspace) {
        // Keep the model IDs and permission modes in their original wire format.
        const options = props.options.map(option => option.label === 'Default'
            ? { ...option, label: t('newSession.model.default') }
            : option)
        return <WorkspaceLocationPicker {...props} options={options} placeholder={props.value || t('newSession.model.default')} />
    }

    return (
        <SelectControl
            aria-label={props.label}
            data-testid={props.testId}
            value={props.value}
            onChange={event => props.onChange(event.target.value)}
            disabled={props.disabled}
            className="py-2 pl-3 text-sm rounded-lg border border-[var(--app-divider)] bg-[var(--app-bg)] text-[var(--app-text)] focus:outline-none focus:ring-2 focus:ring-[var(--app-link)] disabled:opacity-50"
        >
            {groupPickerOptions(props.options).map(([group, options]) => {
                const items = options.map(option => (
                    <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>
                ))
                return group ? <optgroup key={group} label={group}>{items}</optgroup> : items
            })}
        </SelectControl>
    )
}
