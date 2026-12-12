import { ControlButton } from '@/components/ui/glass-controls'
import '../../chat-chrome.css'
import type { ButtonHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

export const MESSAGE_ACTION_BUTTON_CLASS =
    'chat-message-action inline-flex h-6 min-w-6 items-center justify-center text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)]'

type MessageActionButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title'> & {
    label: string
}

export function MessageActionButton({
    label,
    className,
    children,
    type = 'button',
    ...props
}: MessageActionButtonProps) {
    return (
        <ControlButton
            {...props}
            data-glass-flat
            type={type}
            title={label}
            aria-label={label}
            className={cn(MESSAGE_ACTION_BUTTON_CLASS, className)}
        >
            {children}
        </ControlButton>
    )
}
