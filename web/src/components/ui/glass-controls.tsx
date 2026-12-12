import type { ComponentPropsWithRef } from 'react'
import './glass-controls.css'

/** Keep the native element available to forms, portals, and keyboard handlers. */
export function ControlButton(props: ComponentPropsWithRef<'button'>) {
    return <button data-glass-control="button" {...props} />
}

export function ControlInput(props: ComponentPropsWithRef<'input'>) {
    return <input data-glass-control="field" {...props} />
}

export function ControlTextarea(props: ComponentPropsWithRef<'textarea'>) {
    return <textarea data-glass-control="field" {...props} />
}

export function ControlSelect(props: ComponentPropsWithRef<'select'>) {
    return <select data-glass-control="field" {...props} />
}
