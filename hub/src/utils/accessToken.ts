import { createHash } from 'node:crypto'
import type { AccountStore } from '../store/accountStore'
import { constantTimeEquals } from './crypto'

export const DEFAULT_NAMESPACE = 'default'

export type OwnerTokenVerifier = { sha256: string; passkeyFingerprint: string }
export type OwnerToken = string | OwnerTokenVerifier

export function hashOwnerToken(key: string): string {
    return createHash('sha256').update(key).digest('hex')
}

// The entire key is opaque. In particular, the caller cannot select a namespace.
export function resolveAccessToken(raw: string, ownerKey: OwnerToken, accounts?: AccountStore) {
    const key = raw.trim()
    if (!key || key.includes(':')) return null
    const matchesOwner = typeof ownerKey === 'string'
        ? constantTimeEquals(key, ownerKey)
        : constantTimeEquals(hashOwnerToken(key), ownerKey.sha256)
    if (matchesOwner) return { namespace: DEFAULT_NAMESPACE, account: null }
    const account = accounts?.authenticate(key)
    return account ? { namespace: account.namespace, account } : null
}
