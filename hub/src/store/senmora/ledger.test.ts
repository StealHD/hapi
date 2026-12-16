import { Database } from 'bun:sqlite'
import { expect, it } from 'bun:test'
import { applyExtensions, manifest, readLedger, steps } from './ledger'

it('keeps the official version unchanged when adding a Senmora migration', () => {
    const db = new Database(':memory:')
    try {
        db.exec('CREATE TABLE push_subscriptions(id); CREATE TABLE fcm_devices(id); PRAGMA user_version=39')
        db.transaction(() => applyExtensions(db, { recorded: 0, present: 0, legacyHeader: null }))()
        const before = db.query('SELECT * FROM senmora_migrations ORDER BY id').all()
        expect(readLedger(db)).toEqual({ count: 2, legacyHeader: null })
        const plan = manifest([...steps, { id: '003_test', sql: 'CREATE TABLE senmora_test(id INTEGER)' }])
        db.transaction(() => applyExtensions(db, { recorded: 2, present: 2, legacyHeader: null }, plan))()
        expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 39 })
        expect(db.query('SELECT * FROM senmora_migrations ORDER BY id LIMIT 2').all()).toEqual(before)
        expect(db.query('SELECT * FROM senmora_test').all()).toEqual([])
        expect(() => readLedger(db)).toThrow('history mismatch')
    } finally {
        db.close()
    }
})

it('rejects duplicate, skipped and out-of-order migration IDs', () => {
    expect(() => manifest([...steps, steps[0]!])).toThrow('duplicate')
    expect(() => manifest([steps[1]!])).toThrow('Invalid')
    expect(() => manifest([...steps, { id: '004_gap', sql: '' }])).toThrow('Invalid')
})
