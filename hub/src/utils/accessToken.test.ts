import { describe, expect, it } from 'bun:test'
import { resolveAccessToken } from './accessToken'

describe('resolveAccessToken', () => {
    it('accepts only the complete owner key without a namespace selector', () => {
        expect(resolveAccessToken(' token ', 'token')?.namespace).toBe('default')
        for (const key of ['', 'token:', ':alice', 'token:alice', 'token:default', 'token: alice', 'unknown']) {
            expect(resolveAccessToken(key, 'token')).toBeNull()
        }
    })
})
