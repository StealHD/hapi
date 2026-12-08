import type { AccountStore } from '../store/accountStore'
import { constantTimeEquals } from './crypto'

export const DEFAULT_NAMESPACE = 'default'

// The entire key is opaque. In particular, the caller cannot select a namespace.
export function resolveAccessToken(raw: string, ownerKey: string, accounts?: AccountStore) {
    const key = raw.trim()
    if (!key || key.includes(':')) return null
    if (constantTimeEquals(key, ownerKey)) return { namespace: DEFAULT_NAMESPACE, account: null }
    const account = accounts?.authenticate(key)
    return account ? { namespace: account.namespace, account } : null
}
