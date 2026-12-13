import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveAccessToken } from '../utils/accessToken'
import { cliTokenFingerprint } from '../web/authTokens'
import { getOrCreateJwtSecret } from './jwtSecret'
import { getOrCreateCliApiToken } from './cliApiToken'

function makeTempDir(): string {
    return mkdtempSync(join(tmpdir(), 'hapi-cli-token-test-'))
}

describe('getOrCreateCliApiToken', () => {
    const originalToken = process.env.CLI_API_TOKEN
    const originalMode = process.env.HAPI_OWNER_KEY_HASH_ONLY
    let dir: string | null = null

    afterEach(() => {
        if (originalToken === undefined) {
            delete process.env.CLI_API_TOKEN
        } else {
            process.env.CLI_API_TOKEN = originalToken
        }
        if (originalMode === undefined) delete process.env.HAPI_OWNER_KEY_HASH_ONLY
        else process.env.HAPI_OWNER_KEY_HASH_ONLY = originalMode
        if (dir) {
            rmSync(dir, { recursive: true, force: true })
            dir = null
        }
    })

    it('rejects namespace-suffixed env tokens', async () => {
        dir = makeTempDir()
        process.env.CLI_API_TOKEN = 'base-token:default'

        await expect(getOrCreateCliApiToken(dir)).rejects.toThrow('namespace suffixes are not accepted')
    })

    it('rejects namespace-suffixed file tokens', async () => {
        dir = makeTempDir()
        delete process.env.CLI_API_TOKEN
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({ cliApiToken: 'base-token:default' }))

        await expect(getOrCreateCliApiToken(dir)).rejects.toThrow('namespace suffixes are not accepted')
    })
    it('migrates atomically, preserves passkey bindings and uses the original key after restart', async () => {
        dir = makeTempDir()
        delete process.env.CLI_API_TOKEN
        process.env.HAPI_OWNER_KEY_HASH_ONLY = '1'
        const key = 'legacy-owner-test-key'
        const path = join(dir, 'settings.json')
        const jwtSecret = await getOrCreateJwtSecret(dir)
        const binding = cliTokenFingerprint(jwtSecret, key)
        writeFileSync(path, JSON.stringify({ cliApiToken: key, listenPort: 4321 }))
        await Promise.all([getOrCreateCliApiToken(dir), getOrCreateCliApiToken(dir)])
        const saved = JSON.parse(readFileSync(path, 'utf8'))
        expect(saved.listenPort).toBe(4321)
        expect(saved.cliApiToken).toBeUndefined()
        expect(JSON.stringify(saved)).not.toContain(key)
        delete process.env.HAPI_OWNER_KEY_HASH_ONLY
        const { token } = await getOrCreateCliApiToken(dir)
        expect(cliTokenFingerprint(jwtSecret, token)).toBe(binding)
        expect(resolveAccessToken(key, token)?.namespace).toBe('default')
        for (const invalid of [saved.cliApiTokenVerifier.sha256, binding, 'wrong']) {
            expect(resolveAccessToken(invalid, token)).toBeNull()
        }
    })

    it('requires explicit initialization and never replaces an invalid verifier', async () => {
        dir = makeTempDir()
        delete process.env.CLI_API_TOKEN
        process.env.HAPI_OWNER_KEY_HASH_ONLY = '1'
        await expect(getOrCreateCliApiToken(dir)).rejects.toThrow('requires an existing owner key')
        const path = join(dir, 'settings.json')
        const corrupt = JSON.stringify({ cliApiTokenVerifier: {} })
        writeFileSync(path, corrupt)
        await expect(getOrCreateCliApiToken(dir)).rejects.toThrow()
        expect(readFileSync(path, 'utf8')).toBe(corrupt)
    })
})
