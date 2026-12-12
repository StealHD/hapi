import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { CloseIcon } from '@/components/icons'
import { ControlButton } from './glass-controls'
import { cn } from '@/lib/utils'

const toastVariants = cva(
    'pointer-events-auto w-full max-w-sm glass-panel glass-surface rounded-2xl',
    {
        variants: {
            variant: {
                default: 'text-[var(--app-fg)]'
            }
        },
        defaultVariants: {
            variant: 'default'
        }
    }
)

export type ToastProps = React.HTMLAttributes<HTMLDivElement> &
    VariantProps<typeof toastVariants> & {
    title: string
    body: string
    onClose?: () => void
    action?: { label: string; onClick: () => void }
}

export function Toast({ title, body, onClose, action, className, variant, ...props }: ToastProps) {
    const handleClose = (event: React.MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation()
        onClose?.()
    }
    const handleAction = (event: React.MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation()
        action?.onClick()
    }

    return (
        <div className={cn(toastVariants({ variant }), className)} role="status" {...props}>
            <div className="flex items-start gap-3 p-3">
                <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold leading-5">{title}</div>
                    <div className="mt-1 text-xs text-[var(--app-hint)]">{body}</div>
                </div>
                {action ? (
                    <ControlButton
                        type="button"
                        className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)]"
                        onClick={handleAction}
                    >
                        {action.label}
                    </ControlButton>
                ) : null}
                {onClose ? (
                    <ControlButton
                        type="button"
                        className="flex size-8 shrink-0 items-center justify-center rounded-full text-[var(--app-hint)] hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)]"
                        onClick={handleClose}
                        aria-label="Dismiss"
                    >
                        <CloseIcon className="size-3.5" />
                    </ControlButton>
                ) : null}
            </div>
        </div>
    )
}
