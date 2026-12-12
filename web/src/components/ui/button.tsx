import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'
import { GlassLayer } from '@/components/liquid-glass/glass-layer'
import { ControlButton } from './glass-controls'
import { surfaceOptics } from './glass-optics'
import { cn } from '@/lib/utils'

const buttonVariants = cva(
    'inline-flex items-center justify-center whitespace-nowrap rounded-full text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--app-accent)] disabled:pointer-events-none disabled:opacity-50',
    {
        variants: {
            variant: {
                default: 'bg-[var(--app-button)] text-[var(--app-button-text)] hover:opacity-90',
                secondary: 'bg-[var(--app-secondary-bg)] text-[var(--app-fg)] hover:opacity-90',
                outline: 'border border-[var(--app-border)] bg-transparent hover:bg-[var(--app-subtle-bg)]',
                destructive: 'bg-red-600 text-white hover:bg-red-600/90'
            },
            size: {
                default: 'h-9 px-4 py-2',
                sm: 'h-8 px-3',
                lg: 'h-11 px-6'
            }
        },
        defaultVariants: {
            variant: 'default',
            size: 'default'
        }
    }
)

export interface ButtonProps
    extends React.ButtonHTMLAttributes<HTMLButtonElement>,
        VariantProps<typeof buttonVariants> {
    asChild?: boolean
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
    ({ className, variant, size, asChild = false, children, ...props }, ref) => {
        const classes = cn(buttonVariants({ variant, size, className }))
        if (asChild) {
            return <Slot data-glass-control="link" className={classes} ref={ref} {...props}>{children}</Slot>
        }

        const primary = !variant || variant === 'default'
        return (
            <ControlButton
                className={cn(classes, primary && 'relative isolate overflow-clip')}
                data-glass-host={primary ? '' : undefined}
                ref={ref}
                {...props}
            >
                {primary && <GlassLayer material="tinted" optics={surfaceOptics} disabled={props.disabled} swell={false} pull={false} />}
                {children}
            </ControlButton>
        )
    }
)
Button.displayName = 'Button'

