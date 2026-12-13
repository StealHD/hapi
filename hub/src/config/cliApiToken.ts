/**
 * CLI API Token management
 *
 * Handles automatic generation and persistence of CLI_API_TOKEN.
 * Priority: environment variable > settings.json > auto-generate
 */

import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { hashOwnerToken, type OwnerToken } from '../utils/accessToken'
import { cliTokenFingerprint } from '../web/authTokens'
import { getOrCreateJwtSecret } from './jwtSecret'
import { getSettingsFile, updateSettings } from './settings'

const verifierSchema = z.object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    passkeyFingerprint: z.string().regex(/^[A-Za-z0-9_-]{43}$/)
})

export interface CliApiTokenResult {
    token: OwnerToken
    source: 'env' | 'file' | 'generated'
    isNew: boolean
    filePath: string
}

/**
 * Generate a cryptographically secure random token
 * 32 bytes = 256 bits, base64url encoded = ~43 characters
 */
function generateSecureToken(): string {
    return randomBytes(32).toString('base64url')
}

/**
 * Check if a token appears to be weak
 * Only applies to user-provided tokens (environment variable)
 */
function isWeakToken(token: string): boolean {
    if (token.length < 16) return true

    // Detect common weak patterns
    const weakPatterns = [
        /^[0-9]+$/,                              // Pure numbers
        /^(.)\1+$/,                              // Repeated character
        /^(abc|123|password|secret|token)/i,    // Common prefixes
    ]
    return weakPatterns.some(p => p.test(token))
}

function validateCliApiToken(rawToken: string, source: 'env' | 'file'): string {
    if (rawToken.includes(':')) {
        throw new Error(
            `CLI API token from ${source} must be the base token only; namespace suffixes are not accepted.`
        )
    }
    return rawToken
}

/**
 * Get or create CLI API token
 *
 * Priority:
 * 1. CLI_API_TOKEN environment variable (highest)
 * 2. settings.json cliApiToken field
 * 3. Auto-generate and save to settings.json
 */
export async function getOrCreateCliApiToken(dataDir: string): Promise<CliApiTokenResult> {
    const filePath = getSettingsFile(dataDir)
    const envToken = process.env.CLI_API_TOKEN
    return updateSettings<CliApiTokenResult>(filePath, async (settings) => {
        const stored = settings.cliApiTokenVerifier
        const hashOnly = process.env.HAPI_OWNER_KEY_HASH_ONLY === '1' || stored !== undefined
        if (stored !== undefined) verifierSchema.parse(stored)

        const raw = envToken || settings.cliApiToken
        const source = envToken ? 'env' : 'file'
        if (raw) {
            validateCliApiToken(raw, source)
            if (envToken && isWeakToken(raw)) {
                console.warn('[WARN] CLI_API_TOKEN appears to be weak. Consider using a stronger secret.')
            }
        }
        if (hashOnly) {
            let verifier = stored
            if (raw) {
                const hash = hashOwnerToken(raw)
                if (!envToken && stored && stored.sha256 !== hash) {
                    throw new Error('Conflicting owner key and verifier in Hub settings.')
                }
                if (!stored || stored.sha256 !== hash) {
                    // Keep the existing WebAuthn binding across migration.
                    const jwtSecret = await getOrCreateJwtSecret(dataDir)
                    verifier = { sha256: hash, passkeyFingerprint: cliTokenFingerprint(jwtSecret, raw) }
                }
            }
            if (!verifier) {
                throw new Error('Hash-only Hub requires an existing owner key or a one-time CLI_API_TOKEN to initialize.')
            }
            const write = stored !== verifier || 'cliApiToken' in settings
            delete settings.cliApiToken
            settings.cliApiTokenVerifier = verifier
            return { settings, result: { token: verifier, source, isNew: false, filePath }, write }
        }

        const token = raw || generateSecureToken()
        const write = !settings.cliApiToken
        if (write) settings.cliApiToken = token
        return { settings, result: { token, source: raw ? source : 'generated', isNew: !raw, filePath }, write }
    })
}
