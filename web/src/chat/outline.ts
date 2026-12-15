import type { SessionOutlineItem, SessionOutlineResponse } from '@hapi/protocol/apiTypes'

/** Pages arrive newest first, with chronological rows within each page.
 * A reset replaces all earlier responses, even if the query cache retains them.
 * Identity belongs to the stored message, never to its text or timestamp. */
export function mergeOutlinePages(pages: readonly SessionOutlineResponse[]): SessionOutlineItem[] {
    const items = new Map<string, SessionOutlineItem>()
    let epoch: number | undefined
    for (const page of pages) {
        if (page.page.reset || epoch !== page.page.epoch) items.clear()
        epoch = page.page.epoch
        for (const item of page.items) {
            if (!items.has(item.messageId)) items.set(item.messageId, item)
        }
    }
    return [...items.values()].sort((a, b) => (
        (a.invokedAt ?? a.createdAt) - (b.invokedAt ?? b.createdAt) || a.seq - b.seq
    ))
}

/** Wait for assistant-ui to commit the bounded context. A missing target
 * never triggers a linear walk through the conversation's older pages. */
export async function locateOutlineTargetMessage(
    messageId: string,
    viewport: HTMLElement,
    loadContext: ((id: string) => Promise<boolean>) | undefined,
    signal: AbortSignal
): Promise<HTMLElement | null> {
    const find = () => {
        const element = document.getElementById(getConversationMessageAnchorId(`user-text:${messageId}`))
        return element && viewport.contains(element) ? element : null
    }
    const rendered = find()
    if (signal.aborted || rendered || !loadContext) return signal.aborted ? null : rendered
    if (!await loadContext(messageId) || signal.aborted) return null
    const target = find()
    if (target) return target

    return new Promise(resolve => {
        const finish = () => {
            observer.disconnect()
            window.clearTimeout(timer)
            signal.removeEventListener('abort', finish)
            resolve(signal.aborted ? null : find())
        }
        const observer = new MutationObserver(() => {
            if (find()) finish()
        })
        const timer = window.setTimeout(finish, 4_000)
        signal.addEventListener('abort', finish, { once: true })
        observer.observe(viewport, { childList: true, subtree: true, attributes: true, attributeFilter: ['id'] })
    })
}

export function getConversationMessageAnchorId(messageId: string): string {
    return `hapi-message-${messageId}`
}

/**
 * Find a case-insensitive, whitespace-normalized query within one rendered
 * message part. The returned range can cross Markdown text nodes, so callers
 * can scroll to the actual matching phrase instead of centering a long card.
 */
export function findConversationMessageTextRange(anchor: HTMLElement, query: string): Range | null {
    const normalizedQuery = query.trim().replace(/\s+/g, ' ').toLocaleLowerCase()
    if (!normalizedQuery) return null

    const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT)
    const positions: Array<{ node: Text; offset: number }> = []
    let normalizedText = ''
    let current: Node | null
    while ((current = walker.nextNode())) {
        const node = current as Text
        for (let offset = 0; offset < node.data.length; offset += 1) {
            const character = node.data[offset]!
            if (/\s/.test(character)) {
                if (normalizedText.endsWith(' ')) continue
                normalizedText += ' '
                positions.push({ node, offset })
            } else {
                const normalizedCharacter = character.toLocaleLowerCase()
                normalizedText += normalizedCharacter
                for (let normalizedOffset = 0; normalizedOffset < normalizedCharacter.length; normalizedOffset += 1) {
                    positions.push({ node, offset })
                }
            }
        }
    }

    const matchAt = normalizedText.indexOf(normalizedQuery)
    if (matchAt < 0) return null
    const start = positions[matchAt]
    const end = positions[matchAt + normalizedQuery.length - 1]
    if (!start || !end) return null

    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset + 1)
    return range
}

/**
 * Resolve an anchor for either a rendered assistant-ui message id or a raw
 * HAPI message id. Assistant blocks append their source id after the block
 * kind (for example, `agent-text:<message-id>:0`), so a raw search result
 * does not always have the exact DOM id returned by getConversationMessageAnchorId.
 */
function getConversationMessageCandidates(messageId: string): HTMLElement[] {
    const candidates: HTMLElement[] = []
    const seen = new Set<HTMLElement>()
    const add = (element: HTMLElement | null) => {
        if (!element || seen.has(element)) return
        seen.add(element)
        candidates.push(element)
    }

    for (const element of document.querySelectorAll<HTMLElement>('[data-hapi-source-message-id]')) {
        if (element.getAttribute('data-hapi-source-message-id') === messageId) add(element)
    }

    // Per-part ids before the group-wide marker below: a block that kept both
    // its live and terminal rows only exposes the first as
    // data-hapi-source-message-id, and falling through to the group marker
    // would match the first occurrence anywhere in the joined reply.
    for (const element of document.querySelectorAll<HTMLElement>('[data-hapi-source-part-message-ids]')) {
        const partIds = element.getAttribute('data-hapi-source-part-message-ids')?.split(/\s+/) ?? []
        if (partIds.includes(messageId)) add(element)
    }

    add(document.getElementById(getConversationMessageAnchorId(messageId)))

    for (const element of document.querySelectorAll<HTMLElement>('[data-hapi-source-message-ids]')) {
        const sourceIds = element.getAttribute('data-hapi-source-message-ids')?.split(/\s+/) ?? []
        if (sourceIds.includes(messageId)) add(element)
    }

    const sourceMarker = `:${messageId}`
    for (const element of document.querySelectorAll<HTMLElement>('[id]')) {
        const candidate = element.id
        if (
            candidate.startsWith('hapi-message-')
            && (
                candidate.endsWith(sourceMarker)
                || candidate.includes(`${sourceMarker}:`)
            )
        ) {
            add(element)
        }
    }

    return candidates
}

export function findConversationMessageAnchor(messageId: string, query?: string): HTMLElement | null {
    const candidates = getConversationMessageCandidates(messageId)
    if (query) {
        const matching = candidates.find((element) => findConversationMessageTextRange(element, query) !== null)
        if (matching) return matching
    }
    return candidates[0] ?? null
}
