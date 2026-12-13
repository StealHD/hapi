import type { Database } from 'bun:sqlite'
import type { MfaStore } from './mfaStore'

import type { NativeDevicePlatform, NativePushPreferencesInput, StoredFcmDevice } from './types'
import { getFcmDevicesByNamespace, removeFcmDeviceByToken, upsertFcmDevice } from './fcmDevices'

/**
 * Native-device registry. Despite the historical `fcm_` naming, the table
 * holds every native push registration: Android phone/wear rows (FCM
 * tokens, optional phone `pushKey`) and iOS rows (hex APNs token + `pushKey`). Callers that send
 * through a specific pipeline must pass a platform filter so FCM never sees
 * APNs tokens and vice versa.
 */
export class FcmStore {
    constructor(private readonly db: Database, private readonly mfa?: MfaStore) {
        mfa?.onRevoke((namespace, id) => {
            if (id) db.run('DELETE FROM fcm_devices WHERE namespace = ? AND auth_device_id = ?', [namespace, id])
            else db.run('DELETE FROM fcm_devices WHERE namespace = ?', [namespace])
        })
    }

    upsertDevice(
        namespace: string,
        device: {
            token: string
            platform: NativeDevicePlatform
            deviceId: string
            pushKey?: string
            preferences?: NativePushPreferencesInput
        },
        authDeviceId?: string
    ): void {
        upsertFcmDevice(this.db, namespace, device, authDeviceId)
    }

    removeDeviceByToken(namespace: string, token: string): void {
        removeFcmDeviceByToken(this.db, namespace, token)
    }

    getDevicesByNamespace(namespace: string): StoredFcmDevice[]
    getDevicesByNamespace<P extends NativeDevicePlatform>(
        namespace: string,
        platforms: readonly P[]
    ): Array<StoredFcmDevice & { platform: P }>
    getDevicesByNamespace(
        namespace: string,
        platforms?: readonly NativeDevicePlatform[]
    ): StoredFcmDevice[] {
        return getFcmDevicesByNamespace(this.db, namespace, platforms, this.mfa)
    }
}
