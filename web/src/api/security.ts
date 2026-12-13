import type { ApiError } from './client'
import type { MfaChallenge } from '@hapi/protocol/apiTypes'

export type NewDevice = { deviceName: string; publicKey: string }
export type AuthenticatorSetup = { setupId: string; secret: string; uri: string }
export type RecoveryConfirmation = { confirmationId: string; recoveryCodes: string[] }
export type MfaPrompt = MfaChallenge | { error: 'mfa_enrollment_required' }

export function getMfaPrompt(error: unknown): MfaPrompt | null {
    const response = error as Partial<ApiError> | null
    if (response?.status !== 403) return null
    if (response.code === 'mfa_enrollment_required') return { error: 'mfa_enrollment_required' }
    if (response.code !== 'mfa_required') return null
    try {
        const challengeId = JSON.parse(response.body ?? '').challengeId
        return typeof challengeId === 'string' && challengeId ? { error: 'mfa_required', challengeId } : null
    } catch { return null }
}
