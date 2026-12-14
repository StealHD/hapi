import type { Page } from '@playwright/test'

export async function mockSessionEvents(page: Page) {
    await page.addInitScript(() => {
        // Control the order of SSE updates and the open response without
        // opening a connection to a running Hub.
        Object.defineProperty(window, 'EventSource', { value: class {
            static OPEN = 1
            readyState = 1
            onmessage?: (event: MessageEvent) => void
            private forward = (event: Event) => this.onmessage?.(new MessageEvent('message', {
                data: JSON.stringify((event as CustomEvent).detail),
            }))
            constructor() { window.addEventListener('fixture-sync', this.forward) }
            close() { window.removeEventListener('fixture-sync', this.forward) }
        } })
    })
    return (detail: unknown) => page.evaluate(
        data => window.dispatchEvent(new CustomEvent('fixture-sync', { detail: data })), detail
    )
}
