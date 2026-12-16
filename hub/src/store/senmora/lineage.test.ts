import { Database } from 'bun:sqlite'
import { afterEach, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFixture, type Origin, versionOf } from '../__fixtures__/schemaLineage'
import { SCHEMA_VERSION, Store } from '../index'
import { inspectLineage } from './lineage'

const dirs: string[] = []
function sample(origin: Origin | 'interrupted') {
    const dir = mkdtempSync(join(tmpdir(), 'senmora-lineage-'))
    dirs.push(dir)
    const path = join(dir, 'copy.db')
    createFixture(path, origin)
    return path
}
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

function snapshot(path: string) {
    const db = new Database(path, { readonly: true })
    try {
        const ledger = db.query("SELECT 1 FROM sqlite_schema WHERE name='senmora_migrations'").get()
        return {
            header: versionOf(db),
            schema: db.query('SELECT name, sql FROM sqlite_schema ORDER BY name').all(),
            records: ledger ? db.query('SELECT * FROM senmora_migrations ORDER BY id').all() : []
        }
    } finally {
        db.close()
    }
}

for (const origin of ['core39', 'core40', 'core41', 'core42', 'fork40', 'fork41'] as const) {
    it('identifies ' + origin + ' read-only before any DDL', () => {
        const path = sample(origin)
        const db = new Database(path, { readonly: true })
        try {
            const expected = origin.startsWith('fork') ? 39 : versionOf(db)
            const state = inspectLineage(db)
            expect(state.core).toBe(expected)
            expect(state.present).toBe(versionOf(db) - expected)
            expect(state.recorded).toBe(0)
        } finally {
            db.close()
        }
    })
}

for (const origin of ['fork40', 'fork41'] as const) {
    it('adopts ' + origin + ' once and keeps its header until upstream passes it', () => {
        const path = sample(origin)
        const header = snapshot(path).header
        new Store(path).close()
        const after = snapshot(path)
        expect(after.header).toBe(Math.max(header, SCHEMA_VERSION))
        expect(after.records).toHaveLength(2)
        new Store(path).close()
        expect(snapshot(path)).toEqual(after)
    })
}

const damaged = [
    ['interrupted', '', 'push_subscriptions.auth_device_id'],
    ['empty', 'CREATE TABLE unrelated(id)', 'Unrecognized'],
    ['fork40', 'DROP TABLE hub_account_events', 'hub_account_events'],
    ['fork41', 'DROP TABLE mfa_devices', 'mfa_devices'],
    ['fork41', 'DROP TABLE mfa_recovery', 'mfa_recovery'],
    ['fork41', 'ALTER TABLE mfa_accounts DROP COLUMN generation', 'mfa_accounts'],
    ['fork41', 'ALTER TABLE fcm_devices DROP COLUMN auth_device_id', 'fcm_devices.auth_device_id'],
    ['fork41', 'DROP INDEX mfa_devices_ns; CREATE INDEX mfa_devices_ns ON mfa_devices(uid)', 'mfa_devices_ns'],
    ['fork41', 'ALTER TABLE sessions ADD COLUMN blocked_ack_at INTEGER', 'blocked_ack_at'],
    ['core39', 'DROP INDEX idx_session_receipts_child', 'idx_session_receipts_child'],
    ['core39', 'ALTER TABLE fcm_devices DROP COLUMN preferences_json', 'preferences_json'],
    ['core40', 'ALTER TABLE sessions DROP COLUMN last_notify_status', 'last_notify_status'],
    ['core41', 'ALTER TABLE sessions DROP COLUMN blocked_ack_reason', 'blocked_ack_reason'],
    ['core42', 'ALTER TABLE messages DROP COLUMN swept_at', 'swept_at'],
    ['core42', 'DROP INDEX idx_messages_uninvoked_local; CREATE INDEX idx_messages_uninvoked_local ON messages(seq)', 'idx_messages_uninvoked_local']
] as const

for (const [origin, fault, reason] of damaged) {
    it('rejects ' + origin + ' with ' + reason + ' before any extension writes', () => {
        const path = sample(origin)
        const db = new Database(path)
        if (fault) db.exec(fault)
        const before = snapshot(path)
        try {
            expect(() => inspectLineage(db, true)).toThrow(reason)
        } finally {
            db.close()
        }
        expect(() => new Store(path)).toThrow()
        expect(snapshot(path)).toEqual(before)
    })
}

for (const [sql, reason] of [
    ["UPDATE senmora_migrations SET checksum='bad'", 'history mismatch'],
    ["DELETE FROM senmora_migrations WHERE id='001_accounts'", 'Incomplete'],
    ['ALTER TABLE senmora_migrations DROP COLUMN applied_at', 'ledger schema'],
    ['DROP TABLE mfa_events', 'mfa_events'],
    ['DROP TABLE senmora_migrations', 'Unexpected Senmora schema object']
]) {
    it('checks an already current database on reopen after ' + sql, () => {
        const path = sample('empty')
        new Store(path).close()
        const db = new Database(path)
        db.exec(sql!)
        db.close()
        const before = snapshot(path)
        expect(() => new Store(path)).toThrow(reason)
        expect(snapshot(path)).toEqual(before)
    })
}
