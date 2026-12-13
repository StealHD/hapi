import { createPublicKey, verify, webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClient } from '@/api/client'
import { deviceStorageKey, forgetDevice, refreshDevice, registerDevice } from './trustedDevice'

const hub = 'https://hub.test'
const session = { token: 'short-lived', user: { id: 7 }, deviceId: 'this-browser', expiresAt: 42 }
const keys = new Map<string, CryptoKey>()
const signal = new AbortController().signal

// This IDB seam only implements the three operations used by the key store.
// CryptoKey objects and P-256 signatures are real, supplied by Web Crypto.
function database() {
    return {
        open() {
            const request = {
                onsuccess: () => {},
                result: {
                    close() {},
                    transaction() {
                        const tx = {
                            oncomplete: () => {},
                            objectStore: () => ({
                                put(key: CryptoKey, id: string[]) { keys.set(id.join('/'), key) },
                                get(id: string[]) { return { result: keys.get(id.join('/')) } },
                                delete(id: string[]) { keys.delete(id.join('/')) }
                            })
                        }
                        queueMicrotask(() => tx.oncomplete())
                        return tx
                    }
                }
            }
            queueMicrotask(() => request.onsuccess())
            return request
        }
    }
}

beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto)
    vi.stubGlobal('indexedDB', database())
    localStorage.clear()
    keys.clear()
})
afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    localStorage.clear()
})

describe('trusted browser', () => {
    it('keeps a non-extractable key, discards old bearer credentials and signs each fresh challenge', async () => {
        localStorage.setItem('hapi_access_token::' + hub, 'key')
        localStorage.setItem('hapi_passkey_session::' + hub, 'session')
        const submit = vi.fn(async (_: { publicKey: string }) => session)
        await registerDevice(hub, 'My phone', submit)
        const { publicKey } = submit.mock.calls[0]![0]
        const signingKey = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), type: 'spki', format: 'der' })
        expect(keys.size).toBe(1)
        expect([...keys.values()][0]).toMatchObject({ extractable: false, type: 'private' })
        expect(localStorage.length).toBe(1)
        expect(localStorage.getItem(deviceStorageKey(hub))).toBe(session.deviceId)
        const api = new ApiClient('', { baseUrl: hub })
        const challenge = vi.spyOn(api, 'getDeviceChallenge').mockResolvedValue({ challengeId: 'test-nonce' })
        vi.spyOn(api, 'refreshDevice').mockImplementation(async (id, sig) => {
            expect(id).toBe('test-nonce')
            const signature = Buffer.from(sig, 'base64url')
            expect(signature.length).toBe(64)
            expect(verify('sha256', Buffer.from(id), { key: signingKey, dsaEncoding: 'ieee-p1363' }, signature)).toBe(true)
            return session
        })
        expect(await refreshDevice(api, hub, session.deviceId, signal)).toEqual(session)
        await expect(refreshDevice(api, 'https://other.test', session.deviceId, signal)).rejects.toMatchObject({ code: 'device_storage' })
        forgetDevice(hub)
        expect(localStorage.getItem(deviceStorageKey(hub))).toBeNull()
        await expect(refreshDevice(api, hub, session.deviceId, signal)).rejects.toMatchObject({ code: 'device_storage' })
        expect(challenge).toHaveBeenCalledTimes(1)
    })

    it('never trusts an ID alone and fails before enabling when storage is unavailable', async () => {
        vi.stubGlobal('indexedDB', undefined)
        const submit = vi.fn(async () => session)
        await expect(registerDevice(hub, 'Phone', submit)).rejects.toMatchObject({ code: 'device_storage' })
        expect(submit).not.toHaveBeenCalled()
    })

    it('does not retain a key or change an existing sign-in when the code is rejected', async () => {
        await expect(registerDevice(hub, 'Phone', async () => { throw new Error('rejected') })).rejects.toThrow('rejected')
        expect(keys.size).toBe(0)
        expect(localStorage.length).toBe(0)
    })
})
