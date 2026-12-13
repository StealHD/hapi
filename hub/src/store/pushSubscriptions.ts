import type { Database } from 'bun:sqlite'

import type { StoredPushSubscription } from './types'
import type { MfaStore } from './mfaStore'

export function migratePushAuthDevices(db: Database): void {
    for (const table of ['push_subscriptions', 'fcm_devices']) {
        const columns = db.prepare('PRAGMA table_info(' + table + ')').all() as Array<{ name: string }>
        if (columns.length && !columns.some(row => row.name === 'auth_device_id')) {
            db.exec('ALTER TABLE ' + table + ' ADD COLUMN auth_device_id TEXT')
        }
    }
}

/** Never treat a client-supplied push installation id as an authenticated login. */
export function pushDeviceActive(mfa: MfaStore | undefined, namespace: string, id: string | null): boolean {
    return id ? !!mfa?.validDevice(namespace, id, 'web', false) : !mfa?.required(namespace)
}

type DbPushSubscriptionRow = {
    id: number
    namespace: string
    endpoint: string
    auth_device_id: string | null
    p256dh: string
    auth: string
    created_at: number
}

function toStoredPushSubscription(row: DbPushSubscriptionRow): StoredPushSubscription {
    return {
        id: row.id,
        namespace: row.namespace,
        endpoint: row.endpoint,
        p256dh: row.p256dh,
        auth: row.auth,
        createdAt: row.created_at
    }
}

export function addPushSubscription(
    db: Database,
    namespace: string,
    subscription: { endpoint: string; p256dh: string; auth: string },
    authDeviceId?: string
): void {
    const now = Date.now()
    db.prepare(`
        INSERT INTO push_subscriptions (
            namespace, endpoint, p256dh, auth, created_at, auth_device_id
        ) VALUES (
            @namespace, @endpoint, @p256dh, @auth, @created_at, @auth_device_id
        )
        ON CONFLICT(namespace, endpoint)
        DO UPDATE SET
            p256dh = excluded.p256dh,
            auth = excluded.auth,
            auth_device_id = excluded.auth_device_id,
            created_at = excluded.created_at
    `).run({
        namespace,
        endpoint: subscription.endpoint,
        p256dh: subscription.p256dh,
        auth: subscription.auth,
        auth_device_id: authDeviceId ?? null,
        created_at: now
    })
}

export function removePushSubscription(db: Database, namespace: string, endpoint: string): void {
    db.prepare(
        'DELETE FROM push_subscriptions WHERE namespace = ? AND endpoint = ?'
    ).run(namespace, endpoint)
}

export function getPushSubscriptionsByNamespace(
    db: Database,
    namespace: string,
    mfa?: MfaStore
): StoredPushSubscription[] {
    const rows = db.prepare(
        'SELECT * FROM push_subscriptions WHERE namespace = ? ORDER BY created_at DESC'
    ).all(namespace) as DbPushSubscriptionRow[]
    return rows.filter(row => pushDeviceActive(mfa, namespace, row.auth_device_id)).map(toStoredPushSubscription)
}
