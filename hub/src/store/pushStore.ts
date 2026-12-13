import type { Database } from 'bun:sqlite'
import type { MfaStore } from './mfaStore'

import type { StoredPushSubscription } from './types'
import { addPushSubscription, getPushSubscriptionsByNamespace, removePushSubscription } from './pushSubscriptions'

export class PushStore {
    constructor(private readonly db: Database, private readonly mfa?: MfaStore) {
        mfa?.onRevoke((namespace, id) => {
            if (id) db.run('DELETE FROM push_subscriptions WHERE namespace = ? AND auth_device_id = ?', [namespace, id])
            else db.run('DELETE FROM push_subscriptions WHERE namespace = ?', [namespace])
        })
    }

    addPushSubscription(namespace: string, subscription: { endpoint: string; p256dh: string; auth: string }, authDeviceId?: string): void {
        addPushSubscription(this.db, namespace, subscription, authDeviceId)
    }

    removePushSubscription(namespace: string, endpoint: string): void {
        removePushSubscription(this.db, namespace, endpoint)
    }

    getPushSubscriptionsByNamespace(namespace: string): StoredPushSubscription[] {
        return getPushSubscriptionsByNamespace(this.db, namespace, this.mfa)
    }
}
