import { isObject, isWildcardSearch, matchesSearchQuery, unwrapRoleWrappedRecordEnvelope } from '@hapi/protocol'

// Keep the same user lane as the chat renderer. Claude also emits real
// operator prompts as all-text output arrays, alongside tool-result rows.
function userText(role: string, content: unknown): string | null {
    if (role === 'user') {
        if (typeof content === 'string') return content
        if (!isObject(content) || content.type !== 'text' || typeof content.text !== 'string') return null
        if (content.text.trim() || !Array.isArray(content.attachments)) return content.text
        return content.attachments.flatMap(attachment => (
            isObject(attachment) && typeof attachment.filename === 'string' ? [attachment.filename] : []
        )).join(', ')
    }
    if (role !== 'agent' || !isObject(content) || content.type !== 'output') return null
    const data = content.data
    if (!isObject(data) || data.type !== 'user' || data.isSidechain || data.isMeta || data.isCompactSummary) return null
    const blocks = isObject(data.message) ? data.message.content : null
    if (!Array.isArray(blocks) || !blocks.length) return null
    const parts: string[] = []
    for (const block of blocks) {
        if (!isObject(block) || block.type !== 'text' || typeof block.text !== 'string') return null
        parts.push(block.text)
    }
    return parts.join(' ')
}

const MAX_LABEL_LENGTH = 96

export function outlineLabel(content: unknown, query: string): string | null {
    const record = unwrapRoleWrappedRecordEnvelope(content)
    if (!record) return null
    const meta = isObject(record.meta) ? record.meta : null
    if (meta?.isTranscriptEcho || meta?.sentFrom === 'hapi-system' || meta?.isMeta || meta?.isSidechain) return null
    const text = userText(record.role, record.content)
    if (text === null) return null
    if (meta?.sentFrom === 'cli' && /<(?:local-command-[a-z-]+|command-(?:name|message|args))>/i.test(text)) return null

    // Search the user's original wording and the sent translation. The FTS
    // index and displayed labels can both omit the middle of long prompts.
    const versions = typeof meta?.translatedFrom === 'string' ? [meta.translatedFrom, text] : [text]
    for (const version of versions) {
        const value = version.replace(/\s+/g, ' ').trim()
        if (!value || !matchesSearchQuery(value, query)) continue
        // Place the match within the first two lines even on a narrow phone.
        const match = query && !isWildcardSearch(query) ? value.toLowerCase().indexOf(query.toLowerCase()) : 0
        let start = Math.max(0, match - 12)
        if (start && /[\uDC00-\uDFFF]/.test(value[start]!)) start--
        const prefix = start ? '…' : ''
        const limit = start + MAX_LABEL_LENGTH - prefix.length
        if (value.length <= limit) return prefix + value.slice(start)
        return prefix + value.slice(start, limit - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…'
    }
    return null
}
