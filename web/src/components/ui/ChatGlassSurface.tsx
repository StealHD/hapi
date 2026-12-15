import { createContext, useContext, type ComponentPropsWithRef, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { GlassCard } from '@/components/liquid-glass/glass-card'
import { GlassLayer } from '@/components/liquid-glass/glass-layer'
import { chatPanelOptics, composerGlassOptics } from './glass-optics'
import './chat-glass.css'

// Radix portals also inherit the material selected by the session.
const ChatGlassContext = createContext(false)

export function ChatGlassProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
    return <ChatGlassContext.Provider value={enabled}>{children}</ChatGlassContext.Provider>
}

export function useChatGlass() {
    return useContext(ChatGlassContext)
}

// The transcript scrolls beneath both the action bar and the editor. Use
// its own scrollport as the backdrop so the glass never samples the footer.
export function composerBackdrop(host: HTMLElement) {
    return host.closest('[data-floating-composer]')?.querySelector('.chat-scroll-y') ?? null
}

const chatGlass = { material: 'clear', tint: 0.87, blur: 10 } as const

// A lens with pointer-events:none follows the pointer even through other
// elements. Keep the lens inert and disabled behind its sibling controls.
// This also prevents the keyboard from lighting it via a focused ancestor.
export function ComposerGlass() {
    return (
        <span aria-hidden="true" inert data-disabled="" data-glass-host="" data-glass-skip="" className="composer-glass">
            <GlassLayer {...chatGlass} backdrop={composerBackdrop} optics={composerGlassOptics} pull={false} swell={false} />
        </span>
    )
}

/** Keep the measured host still. Place any scrolling content inside it. */
export function ChatGlassSurface({ scrollClassName, children, ...props }: ComponentPropsWithRef<'div'> & {
    scrollClassName?: string
}) {
    const glass = useChatGlass()
    if (!glass) return <div {...props}>{children}</div>

    return <GlassCard {...props} data-chat-glass="" data-glass-skip=""
        {...chatGlass} optics={chatPanelOptics}>
        {scrollClassName ? <div className={scrollClassName}>{children}</div> : children}
    </GlassCard>
}

// Radix owns positioning, focus restoration and dismissal. The card receives
// the same ref and positioning attributes through its React 19 div props.
export function ChatPopoverContent({ children, ...props }: React.ComponentProps<typeof Popover.Content>) {
    return (
        <Popover.Content {...props} asChild>
            <ChatGlassSurface>{children}</ChatGlassSurface>
        </Popover.Content>
    )
}
