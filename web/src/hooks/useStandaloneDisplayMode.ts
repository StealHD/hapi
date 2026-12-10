import { useSyncExternalStore } from 'react'

const STANDALONE_QUERY = '(display-mode: standalone)'

function isStandalone(): boolean {
    return typeof window !== 'undefined' && (
        (window.navigator as Navigator & { standalone?: boolean }).standalone === true
        || window.matchMedia?.(STANDALONE_QUERY)?.matches === true
    )
}

function subscribe(onChange: () => void): () => void {
    const query = window.matchMedia?.(STANDALONE_QUERY)
    query?.addEventListener?.('change', onChange)
    return () => query?.removeEventListener?.('change', onChange)
}

export function useStandaloneDisplayMode(): boolean {
    return useSyncExternalStore(subscribe, isStandalone, () => false)
}
