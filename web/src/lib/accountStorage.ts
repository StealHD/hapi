// One identity per document. A reload on account changes also discards pending
// queries, SSE cursors, object URLs and the in-memory transcript/draft stores.
let current: string | undefined

export function getNamespaceFromToken(token: string | null): string | null {
    try {
        const payload = token?.split('.')[1]
        if (!payload) return null
        const base64 = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=')
        const decoded = JSON.parse(atob(base64)) as { ns?: unknown }
        return typeof decoded.ns === 'string' ? decoded.ns : null
    } catch {
        return null
    }
}

export function resetAccountDocument() {
    document.documentElement.style.visibility = 'hidden'
    // Changing just the fragment would leave the previous React tree alive.
    window.history.replaceState(null, '', '/')
    window.location.reload()
}

export function activateAccount(token: string, baseUrl: string): boolean {
    const namespace = getNamespaceFromToken(token)
    if (!namespace) return true
    const next = namespace === 'default' ? '' : JSON.stringify([baseUrl, namespace]) + ':'
    if (current !== undefined && current !== next) {
        resetAccountDocument()
        return false
    }
    current = next
    return true
}

export function accountKey(key: string) {
    return (current ?? '') + key
}

// Keep the original owner's keys in place. Even enumeration (message-window
// eviction and draft cleanup) must not collect a different member's entries.
export function accountStorage(storage: Storage, prefix = current): Storage {
    if (!prefix) return storage
    const keys = () => {
        const result: string[] = []
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i)
            if (key?.startsWith(prefix)) result.push(key.slice(prefix.length))
        }
        return result
    }
    return {
        getItem: key => storage.getItem(prefix + key),
        setItem: (key, value) => storage.setItem(prefix + key, value),
        removeItem: key => storage.removeItem(prefix + key),
        get length() { return keys().length },
        key: index => keys()[index] ?? null,
        clear: () => keys().forEach(key => storage.removeItem(prefix + key))
    }
}
