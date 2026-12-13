import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, randomBytes, verify } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { constantTimeEquals } from '../utils/crypto'

export const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export const ticket = () => randomBytes(32).toString('base64url')
export const recoveryCodes = () => Array.from({ length: 10 }, () => randomBytes(16).toString('hex'))

export function base32(bytes: Buffer): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
    let value = 0
    let bits = 0
    let result = ''
    for (const byte of bytes) {
        value = (value << 8) | byte
        bits += 8
        while (bits >= 5) {
            bits -= 5
            result += alphabet[(value >>> bits) & 31]
        }
    }
    if (bits) result += alphabet[(value << (5 - bits)) & 31]
    return result
}

// RFC 6238 / RFC 4226: 160-bit independent seeds, six decimal digits.
export function totp(secret: Buffer, step: number): string {
    const counter = Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(step))
    const mac = createHmac('sha1', secret).update(counter).digest()
    const offset = mac[mac.length - 1]! & 15
    return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

export function validStep(secret: Buffer, code: string, last: number): number | null {
    if (!/^\d{6}$/.test(code)) return null
    const current = Math.floor(Date.now() / 30_000)
    for (const step of [current, current - 1, current + 1]) {
        if (step >= 0 && step > last && constantTimeEquals(totp(secret, step), code)) return step
    }
    return null
}

export class SeedEncryption {
    private key?: Buffer
    constructor(private readonly path: string | null) {}

    private load(create: boolean): Buffer {
        if (this.key) return this.key
        if (!this.path) return this.key = randomBytes(32)
        if (create) {
            try {
                writeFileSync(this.path, randomBytes(32), { mode: 0o600, flag: 'wx' })
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            }
        }
        const stat = statSync(this.path)
        if (!stat.isFile() || stat.size !== 32 || (process.platform !== 'win32' && (stat.mode & 0o077))) {
            throw new Error('MFA key file must contain exactly 32 bytes with private permissions (0600)')
        }
        return this.key = readFileSync(this.path)
    }

    seal(ns: string, seed: Buffer): string {
        const iv = randomBytes(12)
        const cipher = createCipheriv('aes-256-gcm', this.load(true), iv)
        cipher.setAAD(Buffer.from(ns))
        const ciphertext = Buffer.concat([cipher.update(seed), cipher.final()])
        return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
    }

    open(ns: string, sealed: string): Buffer {
        const value = Buffer.from(sealed, 'base64')
        const cipher = createDecipheriv('aes-256-gcm', this.load(false), value.subarray(0, 12))
        cipher.setAAD(Buffer.from(ns))
        cipher.setAuthTag(value.subarray(12, 28))
        return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()])
    }
}

export function browserKey(encoded: string) {
    try {
        const key = createPublicKey({ key: Buffer.from(encoded, 'base64url'), format: 'der', type: 'spki' })
        if (key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1') return key
    } catch { /* malformed SPKI */ }
    return null
}

export function checkSignature(encoded: string, challenge: string, signature: string): boolean {
    const key = browserKey(encoded)
    if (!key) return false
    try {
        return verify('sha256', Buffer.from(challenge), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'))
    } catch {
        return false
    }
}
