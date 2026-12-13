import type { AccountStore } from '../store/accountStore'
import type { MfaStore } from '../store/mfaStore'
import { resolveAccessToken, type OwnerToken } from '../utils/accessToken'

type RunnerAuth = NonNullable<ReturnType<MfaStore['runner']>>
type CliAuthResult =
    | { error: 'mfa_required' | 'Invalid token' }
    | { namespace: string; runner?: RunnerAuth; userId?: number; authVersion?: number }

/** REST and Socket.IO must make exactly the same decision about bare account keys. */
export function authenticateCli(
    token: string,
    ownerKey: OwnerToken,
    accounts?: AccountStore,
    mfa?: MfaStore
): CliAuthResult {
    const runner = token.startsWith('hr_') ? mfa?.runner(token) : null
    if (runner) return { namespace: runner.namespace, runner, userId: runner.userId, authVersion: runner.authVersion }
    const account = resolveAccessToken(token, ownerKey, accounts)
    if (!account) return { error: 'Invalid token' }
    if (mfa?.required(account.namespace)) return { error: 'mfa_required' }
    return { namespace: account.namespace, userId: account.account?.id, authVersion: account.account?.authVersion }
}

/** Machine routing is recorded in metadata, not the legacy nullable machine_id column. */
export function matchesRunner(metadata: unknown, machineId?: string): boolean {
    return !machineId || (typeof metadata === 'object' && metadata !== null
        && 'machineId' in metadata && metadata.machineId === machineId)
}

/** A 30-day trust window exceeds the maximum JS timer delay. Recheck on each wake. */
export function watchDeviceExpiry(mfa: MfaStore | undefined, id: string | undefined, close: () => void): () => void {
    if (!id || !mfa) return () => {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
        const expiry = mfa.deviceExpiry(id)
        if (!expiry || expiry <= Date.now()) return close()
        if (expiry === Number.MAX_SAFE_INTEGER) return
        timer = setTimeout(check, Math.min(2_147_483_647, Math.max(1, expiry - Date.now())))
        timer.unref?.()
    }
    check()
    return () => clearTimeout(timer)
}
