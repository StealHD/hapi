import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test'
import { Database } from 'bun:sqlite'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AccountStore } from '../accountStore'
import { coreStep, createFixture, origins } from '../__fixtures__/schemaLineage'
import { FcmStore } from '../fcmStore'
import { Store } from '../index'
import { MessageStore } from '../messageStore'
import { digest, SeedEncryption } from '../mfaCrypto'
import { MfaStore } from '../mfaStore'
import { PushStore } from '../pushStore'
import { SessionStore } from '../sessionStore'
import { initializeSchema } from './initialize'

let dir: string
let oldKey: string | undefined
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'senmora-upgrade-'))
    oldKey = process.env.HAPI_MFA_KEY_FILE
    process.env.HAPI_MFA_KEY_FILE = join(dir, 'test-key')
})
afterEach(() => {
    if (oldKey === undefined) delete process.env.HAPI_MFA_KEY_FILE
    else process.env.HAPI_MFA_KEY_FILE = oldKey
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
})

// Offline replay of the DDL captured from tiann 4e171e54. The separate fixture
// generator also invokes that revision's real initSchema against the same matrix.
function candidate(db: Database, fail = false) {
    db.exec('PRAGMA foreign_keys=ON')
    return initializeSchema(db, 42, from => {
        for (let v = from + 1; v <= 42; v++) coreStep(db, v)
        db.exec('PRAGMA user_version=42')
    }, () => {
        if (fail) throw new Error('simulated interruption before commit')
        return new MfaStore(db, db.filename)
    })
}

function shape(db: Database) {
    const tables = db.query<{ name: string }, []>(
        "SELECT name FROM pragma_table_list WHERE schema='main' AND name NOT LIKE 'sqlite_%' AND type!='shadow' ORDER BY name"
    ).all()
    const indexes = db.query<{ name: string; sql: string }, []>("SELECT name, sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name").all()
    return {
        indexes: indexes.map(row => row.sql.trim().replace(/\s+/g, ' ')),
        tables: tables.map(({ name }) => ({
            name,
            columns: db.query('SELECT name,type,"notnull",dflt_value,pk FROM pragma_table_info(?) ORDER BY name').all(name),
            keys: db.query('SELECT * FROM pragma_foreign_key_list(?)').all(name),
            unique: db.query(`SELECT il.name, ii.name AS col FROM pragma_index_list(?) il, pragma_index_info(il.name) ii
                WHERE il."unique" = 1 ORDER BY il.name, ii.seqno`).all(name)
        }))
    }
}

for (const origin of origins) {
    it('migrates ' + origin + ' to the v42 candidate, reopens and preserves business data', () => {
        const path = join(dir, origin + '.db')
        createFixture(path, origin)
        // For empty DB use the real fresh core path before replaying later deltas.
        if (origin === 'empty') new Store(path).close()
        const reference = new Store(':memory:')
        const ref = (reference as unknown as { db: Database }).db
        candidate(ref)
        const target = shape(ref)
        reference.close()

        let previous: unknown[] = []
        for (const pass of [1, 2]) {
            const db = new Database(path, { strict: true })
            try {
                candidate(db)
                expect(shape(db)).toEqual(target)
                expect(db.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
                expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
                const records = db.query('SELECT * FROM senmora_migrations ORDER BY id').all()
                if (pass === 1) previous = records
                else expect(records).toEqual(previous)
                const messages = new MessageStore(db)
                const sessions = new SessionStore(db)
                if (origin !== 'empty') {
                    expect(messages.getAllMessages('sample').map(m => m.localId)).toEqual(['sent', 'pending'])
                    expect(db.query('SELECT local_id FROM messages WHERE invoked_at IS NULL').all())
                        .toEqual([{ local_id: 'pending' }])
                    expect(sessions.getSessionByNamespace('sample', 'other')).toBeNull()
                }
                const row = sessions.getOrCreateSession('after', { path: '/test' }, null, 'member-test')
                if (pass === 1) messages.addMessage(row.id, { text: 'post-migration' })
                expect(messages.getAllMessages(row.id)).toHaveLength(1)
                expect(() => db.exec("INSERT INTO hub_accounts(username,namespace,key_hash,created_at) VALUES('bad','default','bad',0)")).toThrow()
            } finally {
                db.close()
            }
        }
    })
}

function protectedFixture() {
    const path = join(dir, 'protected.db')
    createFixture(path, 'fork41')
    const db = new Database(path, { strict: true })
    const ns = 'member-a'
    const runner = 'hr_' + randomBytes(32).toString('hex')
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
    const sealed = new SeedEncryption(process.env.HAPI_MFA_KEY_FILE!).seal(ns, randomBytes(20))
    const now = Date.now()
    try {
        db.run(`INSERT INTO hub_accounts(id,username,namespace,key_hash,status,auth_version,created_at)
            VALUES(1,'A',?,?,'active',3,1),(2,'B','member-b',?,'disabled',2,1)`,
            [ns, digest('test-a'), digest('test-b')])
        db.run('INSERT INTO hub_account_events(account_id,action,created_at) VALUES(1,?,1)', ['create'])
        db.run('INSERT INTO mfa_accounts(ns,seed,required,generation,last_step) VALUES(?,?,1,4,5)', [ns, sealed])
        db.run('INSERT INTO mfa_recovery(ns,hash) VALUES(?,?)', [ns, digest('test-recovery')])
        db.run(`INSERT INTO mfa_devices(id,ns,uid,version,name,kind,created,seen,expiry,spki,token_hash,machine)
            VALUES('web',?,1,'3','web','web',?,?,?, ?,NULL,NULL),
                  ('mac',?,1,'3','mac','runner',?,?,NULL,NULL,?,'machine')`,
            [ns, now, now, now + 600000, spki, ns, now, now, digest(runner)])
        new PushStore(db).addPushSubscription(ns, { endpoint: 'https://test.invalid', p256dh: 'x', auth: 'x' }, 'web')
        new FcmStore(db).upsertDevice(ns, { platform: 'ios', deviceId: 'ios', token: 'test' }, 'web')
    } finally {
        db.close()
    }
    return { path, ns, runner, privateKey }
}

it('keeps active and disabled members, MFA, signed browser refresh, Runner and push links through both upgrades', () => {
    const { path, ns, runner, privateKey } = protectedFixture()
    new Store(path).close()
    const db = new Database(path, { strict: true })
    try {
        candidate(db)
        const mfa = candidate(db)
        const accounts = new AccountStore(db)
        expect(accounts.authenticate('test-a')).toMatchObject({ namespace: ns, authVersion: 3 })
        expect(accounts.authenticate('test-b')).toBeNull()
        expect(db.query('SELECT action FROM hub_account_events').all()).toEqual([{ action: 'create' }])
        expect(mfa.generation(ns)).toBe(4)
        expect(mfa.overview(ns).remainingCodes).toBe(1)
        expect(mfa.runner(runner)).toMatchObject({ namespace: ns, machineId: 'machine', authVersion: 3 })
        const { challengeId } = mfa.challenge('web')
        const proof = sign('sha256', Buffer.from(challengeId), { key: privateKey, dsaEncoding: 'ieee-p1363' })
        expect(mfa.refresh(challengeId, proof.toString('base64url'))).toMatchObject({ namespace: ns, deviceId: 'web' })
        const push = new PushStore(db, mfa)
        const fcm = new FcmStore(db, mfa)
        expect(push.getPushSubscriptionsByNamespace(ns)).toHaveLength(1)
        expect(fcm.getDevicesByNamespace(ns)).toHaveLength(1)
        expect(mfa.validDevice('member-b', 'web')).toBe(false)
        mfa.revoke(ns, 'web', 'test')
        expect(push.getPushSubscriptionsByNamespace(ns)).toHaveLength(0)
        expect(fcm.getDevicesByNamespace(ns)).toHaveLength(0)
        expect(mfa.validDevice(ns, 'mac', 'runner')).toBe(true)
    } finally {
        db.close()
    }
})

for (const cause of ['interruption', 'wrong key', 'missing key']) {
    it('rolls back all DDL, version and extension records on ' + cause, () => {
        const { path, runner } = protectedFixture()
        const key = process.env.HAPI_MFA_KEY_FILE
        if (cause !== 'interruption') {
            process.env.HAPI_MFA_KEY_FILE = join(dir, 'different-key')
            if (cause === 'wrong key') writeFileSync(process.env.HAPI_MFA_KEY_FILE, randomBytes(32), { mode: 0o600 })
            expect(() => new Store(path)).toThrow()
        }
        const db = new Database(path, { strict: true })
        try {
            const before = shape(db)
            expect(() => candidate(db, cause === 'interruption')).toThrow()
            expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 41 })
            expect(db.query("SELECT name FROM sqlite_schema WHERE name='senmora_migrations'").get()).toBeNull()
            expect(shape(db)).toEqual(before)
            process.env.HAPI_MFA_KEY_FILE = key!
            expect(candidate(db).runner(runner)).toBeTruthy()
        } finally {
            db.close()
        }
    })
}

it('does not report a successful migration before key validation and commit', () => {
    const { path } = protectedFixture()
    new Store(path).close()
    const original = new Database(path)
    original.exec('PRAGMA user_version=38')
    original.close()
    process.env.HAPI_MFA_KEY_FILE = join(dir, 'missing')
    const log = spyOn(console, 'log').mockImplementation(() => {})
    try {
        expect(() => new Store(path)).toThrow()
        expect(log.mock.calls.some(([line]) => String(line).includes('Migrating database schema'))).toBe(true)
        expect(log.mock.calls.some(([line]) => String(line).includes('migration complete'))).toBe(false)
        const db = new Database(path, { readonly: true })
        expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 38 })
        db.close()
    } finally {
        log.mockRestore()
    }
})
