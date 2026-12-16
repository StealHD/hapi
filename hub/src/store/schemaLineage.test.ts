import { Database } from 'bun:sqlite'
import { afterEach, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coreStep, createFixture, origins, versionOf } from './__fixtures__/schemaLineage'

const dirs: string[] = []
function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'hapi-lineage-'))
    dirs.push(dir)
    return join(dir, 'test.db')
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

for (const origin of [...origins, 'interrupted'] as const) {
    it('reproduces the historical shape of ' + origin, () => {
        const path = fixture()
        createFixture(path, origin)
        const db = new Database(path, { readonly: true })
        try {
            const has = (t: string, c: string) =>
                db.query('SELECT name FROM pragma_table_info(?) WHERE name=?').get(t, c) !== null
            const n = origin === 'empty' ? 0 : origin === 'interrupted' ? 40 : Number(origin.slice(-2))
            expect(versionOf(db)).toBe(n)
            expect(has('sessions', 'last_notify_status')).toBe(origin.startsWith('core') && n >= 40)
            expect(has('sessions', 'blocked_ack_at')).toBe(origin.startsWith('core') && n >= 41)
            expect(has('messages', 'agent_delivered')).toBe(origin === 'core42')
            expect(has('hub_accounts', 'key_hash')).toBe(origin.startsWith('fork') || origin === 'interrupted')
            expect(has('mfa_accounts', 'seed')).toBe(origin === 'fork41')
            expect(has('push_subscriptions', 'auth_device_id')).toBe(origin === 'fork41' || origin === 'interrupted')
            expect(has('fcm_devices', 'auth_device_id')).toBe(origin === 'fork41')
            expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
        } finally {
            db.close()
        }
    })
}

// A negative control: a successful integrity check cannot detect missing application columns.
for (const source of ['fork40', 'fork41'] as const) {
    it('reproduces skipped migrations when trusting only user_version for ' + source, () => {
        const path = fixture()
        createFixture(path, source)
        const db = new Database(path)
        try {
            for (let v = versionOf(db) + 1; v <= 42; v++) coreStep(db, v)
            db.exec('PRAGMA user_version=42')
            expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
            const skipped = ['last_notify_status', 'last_notify_at', 'last_notify_note']
            if (source === 'fork41') skipped.push('blocked_ack_at', 'blocked_ack_reason')
            for (const column of skipped) {
                expect(() => db.prepare('SELECT ' + column + ' FROM sessions').all())
                    .toThrow('no such column: ' + column)
            }
            expect(db.prepare('SELECT agent_delivered FROM messages').all()).toHaveLength(2)
        } finally {
            db.close()
        }
    })
}
