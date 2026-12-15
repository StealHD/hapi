import { describe, expect, it, vi } from 'vitest'
import type { SessionOutlineResponse } from '@hapi/protocol/apiTypes'
import {
    findConversationMessageAnchor,
    findConversationMessageTextRange,
    locateOutlineTargetMessage,
    mergeOutlinePages
} from '@/chat/outline'

function page(ids: number[], epoch = 1, reset = false): SessionOutlineResponse {
    return {
        items: ids.map(seq => ({
            messageId: String(seq), seq, createdAt: 100 - seq, invokedAt: 100, label: 'same prompt'
        })),
        page: { epoch, reset, nextBeforeAt: 100, nextBeforeSeq: ids[0] ?? null, hasMore: true }
    }
}

describe('conversation outline', () => {
    it('merges overlapping pages by raw message id without losing repeated prompts or newer rows', () => {
        const pages = Array.from({ length: 20 }, (_, index) => page(
            Array.from({ length: 61 }, (_, i) => (19 - index) * 60 + i + 1)
        ))
        expect(mergeOutlinePages(pages).map(item => item.seq)).toEqual(
            Array.from({ length: 1_201 }, (_, index) => index + 1)
        )
    })

    it('drops prior epochs and orders a fresh page by invocation time with creation time fallback', () => {
        const fresh = page([2, 3, 4], 2, true)
        fresh.items[2]!.invokedAt = null
        for (const reset of [true, false]) {
            fresh.page.reset = reset
            expect(mergeOutlinePages([page([7, 8]), fresh]).map(item => item.seq)).toEqual([4, 2, 3])
        }
    })

    it('uses a raw id once for missing context, then waits for the user row to render', async () => {
        const viewport = document.createElement('div')
        const target = document.createElement('div')
        target.id = 'hapi-message-user-text:target'
        document.body.append(viewport)
        try {
            const load = vi.fn(async () => {
                window.setTimeout(() => viewport.appendChild(target), 10)
                return true
            })
            const signal = new AbortController().signal
            expect(await locateOutlineTargetMessage('target', viewport, load, signal)).toBe(target)
            expect(load).toHaveBeenCalledWith('target')
            expect(await locateOutlineTargetMessage('target', viewport, load, signal)).toBe(target)
            expect(load).toHaveBeenCalledTimes(1)
        } finally {
            viewport.remove()
        }
    })

    it('leaves failed and abandoned context requests unlocated', async () => {
        const controller = new AbortController()
        const viewport = document.createElement('div')
        expect(await locateOutlineTargetMessage('id', viewport, async () => false, controller.signal)).toBeNull()
        const pending = locateOutlineTargetMessage('id', viewport, async () => true, controller.signal)
        await Promise.resolve()
        controller.abort()
        expect(await pending).toBeNull()
    })

    it('finds rendered block anchors for raw HAPI message ids', () => {
        const direct = document.createElement('div')
        direct.id = 'hapi-message-user-text:direct'
        const rendered = document.createElement('div')
        rendered.id = 'hapi-message-agent-text:raw-message:0'
        const joined = document.createElement('div')
        joined.id = 'hapi-message-tool-call:tool-1'
        joined.setAttribute('data-hapi-source-message-ids', 'tool-source raw-message-2')
        const fragment = document.createElement('div')
        fragment.setAttribute('data-hapi-source-message-id', 'raw-message-3')
        joined.append(fragment)
        document.body.append(direct, rendered, joined)

        expect(findConversationMessageAnchor('direct')).toBe(direct)
        expect(findConversationMessageAnchor('raw-message')).toBe(rendered)
        expect(findConversationMessageAnchor('raw-message-2')).toBe(joined)
        expect(findConversationMessageAnchor('raw-message-3')).toBe(fragment)

        direct.remove()
        rendered.remove()
        joined.remove()
    })

    it('anchors a terminal-row hit to its own part when two streams share a phrase', () => {
        // Each stream kept a live and a terminal row, so the part exposes the
        // live id singly but carries both. A hit on the later stream's
        // terminal row must land on that part, not on the group marker (which
        // would select the first occurrence in the whole reply).
        const group = document.createElement('div')
        group.setAttribute('data-hapi-source-message-ids', 'live-1 terminal-1 live-2 terminal-2')

        const firstPart = document.createElement('div')
        firstPart.setAttribute('data-hapi-source-message-id', 'live-1')
        firstPart.setAttribute('data-hapi-source-part-message-ids', 'live-1 terminal-1')
        firstPart.textContent = 'The shared phrase appears here first'

        const secondPart = document.createElement('div')
        secondPart.setAttribute('data-hapi-source-message-id', 'live-2')
        secondPart.setAttribute('data-hapi-source-part-message-ids', 'live-2 terminal-2')
        secondPart.textContent = 'The shared phrase appears here again'

        group.append(firstPart, secondPart)
        document.body.append(group)

        expect(findConversationMessageAnchor('terminal-2')).toBe(secondPart)
        expect(findConversationMessageAnchor('terminal-2', 'shared phrase')).toBe(secondPart)
        expect(findConversationMessageAnchor('terminal-1', 'shared phrase')).toBe(firstPart)
        // Group-wide ids still resolve for callers with no per-part marker.
        expect(findConversationMessageAnchor('live-1')).toBe(firstPart)

        group.remove()
    })

    it('selects the rendered block containing the search query when a message is split', () => {
        const first = document.createElement('div')
        first.setAttribute('data-hapi-source-message-id', 'raw-message')
        first.textContent = 'Earlier block'
        const second = document.createElement('div')
        second.setAttribute('data-hapi-source-message-id', 'raw-message')
        second.textContent = 'The matching phrase is here'
        document.body.append(first, second)

        expect(findConversationMessageAnchor('raw-message')).toBe(first)
        expect(findConversationMessageAnchor('raw-message', 'matching phrase')).toBe(second)

        first.remove()
        second.remove()
    })

    it('finds a normalized search phrase across rendered text nodes', () => {
        const anchor = document.createElement('div')
        anchor.append('KV ', document.createElement('strong'))
        anchor.querySelector('strong')!.textContent = 'Cache'
        anchor.append(' is reusable')
        document.body.append(anchor)

        const range = findConversationMessageTextRange(anchor, '  kv   cache ')

        expect(range).not.toBeNull()
        expect(range!.toString()).toBe('KV Cache')
        anchor.remove()
    })

    it('keeps highlights aligned after whitespace collapse and case folding', () => {
        const anchor = document.createElement('div')
        anchor.textContent = 'Use   İSTANBUL'
        document.body.append(anchor)

        const range = findConversationMessageTextRange(anchor, 'use i\u0307stanbul')

        expect(range).not.toBeNull()
        expect(range!.toString()).toBe('Use   İSTANBUL')
        anchor.remove()
    })
})
