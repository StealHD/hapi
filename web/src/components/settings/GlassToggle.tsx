import { GlassLayer } from '@/components/liquid-glass/glass-layer'
import { ControlInput } from '@/components/ui/glass-controls'
import './settings-surfaces.css'

const thumbOptics = { bevel: 0.35, rim: 0.45, reflection: 0.35, shadow: 0.35 }

export function GlassToggle(props: {
    label: string
    checked: boolean
    disabled?: boolean
    onChange: (checked: boolean) => void
}) {
    return (
        <label className="settings-toggle">
            <ControlInput
                type="checkbox"
                aria-label={props.label}
                checked={props.checked}
                disabled={props.disabled}
                onChange={(event) => props.onChange(event.target.checked)}
            />
            <span aria-hidden="true" className="settings-toggle-track" />
            <span aria-hidden="true" className="settings-toggle-thumb">
                <span data-glass-host="">
                    <GlassLayer material="tinted" swell={false} optics={thumbOptics} disabled={props.disabled} />
                </span>
            </span>
        </label>
    )
}
