import { randomId } from '@/lib/randomId'
import { passkeyBase64url } from '@hapi/protocol/passkey'
import type { MfaSession } from '@hapi/protocol/apiTypes'
import type { NewDevice } from '@/api/security'
import { ApiClient, ApiError } from '@/api/client'

// The only reference persisted outside IndexedDB is a public device ID. An
// unrelated Hub cannot ask this browser to sign with another Hub's key.
export const deviceStorageKey = (hub: string) => `hapi_device::${hub}`

function localFailure() {
    return new ApiError('Device key unavailable', 403, 'device_storage')
}

async function keyStore(hub: string, id: string, operation: 'read' | 'delete' | CryptoKey): Promise<CryptoKey | undefined> {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('hapi-device-keys', 1)
        req.onupgradeneeded = () => req.result.createObjectStore('keys')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
    })
    try {
        return await new Promise<CryptoKey | undefined>((resolve, reject) => {
            const tx = db.transaction('keys', operation === 'read' ? 'readonly' : 'readwrite')
            const store = tx.objectStore('keys')
            const key = [hub, id]
            const req = operation === 'read' ? store.get(key)
                : operation === 'delete' ? store.delete(key) : store.put(operation, key)
            tx.oncomplete = () => resolve(operation === 'read' ? req.result : undefined)
            tx.onabort = () => reject(tx.error)
        })
    } finally {
        db.close()
    }
}

export function forgetDevice(hub: string, expectedId?: string) {
    try {
        const id = localStorage.getItem(deviceStorageKey(hub))
        // Another tab may already have replaced the revoked session.
        if (expectedId && id !== expectedId) return
        localStorage.removeItem(deviceStorageKey(hub))
        if (id) void keyStore(hub, id, 'delete').catch(() => {})
    } catch { /* Disabled storage has no usable device credential. */ }
}

export function checkDeviceSupport(hub: string) {
    const url = new URL(hub)
    if (!globalThis.crypto?.subtle || !globalThis.indexedDB ||
        (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
        throw localFailure()
    }
}

export async function prepareDevice(hub: string) {
    checkDeviceSupport(hub)
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
    const publicKey = passkeyBase64url(new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey)))
    // Probe actual CryptoKey persistence *before* committing a change to the
    // account. Some private browser modes expose IDB but reject all writes.
    const probe = randomId()
    try {
        localStorage.setItem(probe, '')
        localStorage.removeItem(probe)
        await keyStore(hub, probe, pair.privateKey)
        await keyStore(hub, probe, 'delete')
    } catch { throw localFailure() }
    return { publicKey, privateKey: pair.privateKey }
}

export async function registerDevice(
    hub: string,
    deviceName: string,
    submit: (device: NewDevice) => Promise<MfaSession>,
    prepared?: Awaited<ReturnType<typeof prepareDevice>>
): Promise<MfaSession> {
    const { publicKey, privateKey } = prepared ?? await prepareDevice(hub)
    const session = await submit({ deviceName, publicKey })
    try {
        if (!session.deviceId || !session.token) throw localFailure()
        await keyStore(hub, session.deviceId, privateKey)
        const previous = localStorage.getItem(deviceStorageKey(hub))
        localStorage.setItem(deviceStorageKey(hub), session.deviceId)
        localStorage.removeItem(`hapi_access_token::${hub}`)
        localStorage.removeItem(`hapi_passkey_session::${hub}`)
        if (previous && previous !== session.deviceId) void keyStore(hub, previous, 'delete').catch(() => {})
        return session
    } catch { throw localFailure() }
}

export async function refreshDevice(api: ApiClient, hub: string, deviceId: string, signal: AbortSignal) {
    checkDeviceSupport(hub)
    const key = await keyStore(hub, deviceId, 'read').catch(() => undefined)
    if (!key || key.type !== 'private' || key.extractable) throw localFailure()
    const { challengeId } = await api.getDeviceChallenge(deviceId, signal)
    const signed = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(challengeId)
    ).catch(() => { throw localFailure() })
    const auth = await api.refreshDevice(challengeId, passkeyBase64url(new Uint8Array(signed)), signal)
    if (auth.deviceId !== deviceId) throw new ApiError('Device changed', 401, 'device_revoked')
    return auth
}
