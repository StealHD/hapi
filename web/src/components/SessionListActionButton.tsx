import { createContext, forwardRef, useContext, type ButtonHTMLAttributes, type ReactNode } from 'react'

type ActionButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
    dock?: boolean
    label: string
    icon: ReactNode
    active?: boolean
    primary?: boolean
}

export const SessionListActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(
    function SessionListActionButton({ dock, label, icon, active, primary, className, ...buttonProps }, ref) {
        return (
            <button
                ref={ref}
                type="button"
                title={label}
                aria-label={label}
                {...buttonProps}
                className={dock ? 'session-dock-action' : className}
                data-active={dock && active || undefined}
                data-primary={dock && primary || undefined}
            >
                {dock ? (
                    <>
                        <span className="session-dock-glyph" aria-hidden="true">{icon}</span>
                        <span className="session-dock-label">{label}</span>
                    </>
                ) : icon}
            </button>
        )
    }
)

export const SessionListNavigationContext = createContext((navigate: () => void) => navigate())

export function SessionListNavigationButton({ onNavigate, ...props }: Omit<ActionButtonProps, 'onClick'> & { onNavigate: () => void }) {
    const leaveList = useContext(SessionListNavigationContext)
    return <SessionListActionButton {...props} onClick={() => leaveList(onNavigate)} />
}
