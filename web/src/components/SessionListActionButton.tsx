import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'

import { ControlButton } from '@/components/ui/glass-controls'
import './sessionDockGlass.css'

type ActionButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
    dock?: boolean
    label: string
    icon: ReactNode
    active?: boolean
}

export const SessionListActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(
    function SessionListActionButton({ dock, label, icon, active, className, ...buttonProps }, ref) {
        const Action = dock ? 'button' : ControlButton
        return (
            <Action
                ref={ref}
                type="button"
                title={label}
                aria-label={label}
                {...buttonProps}
                className={dock ? 'session-dock-action' : className}
                data-active={dock && active || undefined}
            >
                {dock ? (
                    <>
                        <span className="session-dock-glyph" aria-hidden="true">{icon}</span>
                        <span className="session-dock-label">{label}</span>
                    </>
                ) : icon}
            </Action>
        )
    }
)
