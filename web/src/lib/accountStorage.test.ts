// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { accountStorage } from './accountStorage'

beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
})

it('keeps existing owner data and segregates lookup, enumeration and eviction', () => {
    for (const raw of [sessionStorage, localStorage]) {
        raw.setItem('draft', 'owner')
        const alice = accountStorage(raw, 'a:')
        const bob = accountStorage(raw, 'b:')
        expect(alice.getItem('draft')).toBeNull()
        alice.setItem('draft', 'private')
        bob.setItem('draft', 'other')
        expect(alice.getItem('draft')).toBe('private')
        expect(alice.length).toBe(1)
        expect(alice.key(0)).toBe('draft')
        expect(alice.key(1)).toBeNull()
        alice.clear()
        expect(bob.getItem('draft')).toBe('other')
        expect(raw.getItem('draft')).toBe('owner')
    }
})

it('binds local and attachment storage to the authenticated account before showing data', async () => {
    const jwt = (ns: string) => 'x.' + btoa(JSON.stringify({ ns })) + '.y'
    for (const ns of ['alice', 'bob', 'default']) {
        vi.resetModules()
        const { activateAccount, accountKey, accountStorage } = await import('./accountStorage')
        expect(activateAccount(jwt(ns), 'https://example.org')).toBe(true)
        const storage = accountStorage(localStorage)
        expect(storage.getItem('recent')).toBeNull()
        storage.setItem('recent', ns)
        expect(activateAccount(jwt(ns), 'https://example.org')).toBe(true)
        expect(storage.getItem('recent')).toBe(ns)
        expect(accountKey('attachments')).toBe(ns === 'default' ? 'attachments' : JSON.stringify(['https://example.org', ns]) + ':attachments')
    }
})
