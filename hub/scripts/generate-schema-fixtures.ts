/**
 * Run from a checkout containing these four commits with Bun dependencies installed.
 * Rebuilds only schema DDL in a private temporary directory. No user DB is opened.
 * Keep the snapshots checked in: the migration gate also runs on shallow CI checkouts.
 */
import { Database } from 'bun:sqlite'
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomBytes } from 'node:crypto'
import { createFixture, origins, versionOf } from '../src/store/__fixtures__/schemaLineage'
import { initializeSchema } from '../src/store/senmora/initialize'
import { MfaStore } from '../src/store/mfaStore'
import { SeedEncryption, digest } from '../src/store/mfaCrypto'
import { Store } from '../src/store'

// Simulate a restore with a WAL-backed, protected v41 file and its matching key.
// No arguments accept a user database, service endpoint or credentials.
function rehearseRestore(Legacy: typeof Store, temp: string) {
    const source = join(temp, 'source.db')
    const snapshot = join(temp, 'snapshot.db')
    const key = join(temp, 'source.key')
    process.env.HAPI_MFA_KEY_FILE = key
    const old = new Legacy(source)
    const who = old.accounts.create('fixture')!
    const ns = old.accounts.authenticate(who.key)!.namespace
    const session = old.sessions.getOrCreateSession('legacy', { path: '/fixture' }, null, ns)
    old.messages.addMessage(session.id, { text: 'offline fixture' }, 'pending')
    const db = (old as unknown as { db: Database }).db
    const token = 'hr_' + randomBytes(32).toString('hex')
    db.run('INSERT INTO mfa_accounts(ns,required,seed) VALUES(?,1,?)',
        [ns, new SeedEncryption(key).seal(ns, randomBytes(20))])
    db.run(`INSERT INTO mfa_devices(id,ns,uid,version,name,kind,created,seen,token_hash,machine)
        VALUES('mac',?,?,'1','Mac','runner',1,1,?,'test-machine')`, [ns, who.id, digest(token)])
    db.prepare('VACUUM INTO ?').run(snapshot)
    copyFileSync(key, snapshot + '.key')
    old.close()

    function verify(K: typeof Store, file: string) {
        const store = new K(file)
        try {
            assert.equal(store.accounts.authenticate(who.key)?.namespace, ns)
            assert(store.mfa.enabled(ns))
            assert.equal(store.mfa.runner(token)?.machineId, 'test-machine')
            assert.equal(store.messages.getAllMessages(session.id).length, 1)
            assert.equal(store.sessions.getSessionByNamespace(session.id, 'default'), null)
            const d = (store as unknown as { db: Database }).db
            assert.equal(d.query('SELECT id FROM messages WHERE invoked_at IS NULL').all().length, 1)
            assert.deepEqual(d.query('PRAGMA foreign_key_check').all(), [])
            assert.deepEqual(d.query('PRAGMA integrity_check').get(), { integrity_check: 'ok' })
        } finally {
            store.close()
        }
    }

    verify(Store, source)
    const rollback = join(temp, 'restored.db')
    copyFileSync(snapshot, rollback)
    copyFileSync(snapshot + '.key', rollback + '.key')
    process.env.HAPI_MFA_KEY_FILE = rollback + '.key'
    verify(Legacy, rollback)
    const restored = new Database(rollback, { readonly: true })
    assert.equal(versionOf(restored), 41)
    assert.equal(restored.query("SELECT name FROM sqlite_schema WHERE name='senmora_migrations'").get(), null)
    restored.close()
    console.log('PASS isolated v41 snapshot + independent key, candidate open, matched legacy restore and device login')
}

const check = process.argv.includes('--check')
const revisions = {
    core39: '12f090e00f937ff0e7860ad85b97273e20645bae', // tiann v0.37.3
    fork40: 'adeec846913f841a5eaa5450d7937c4521af3d70', // client-v1.3.3
    fork41: '4dcae621b291ddad7c75b4572f903f54c1370afb', // client-v1.4.6
    core42: '4e171e54c6828e4aac9b8e6bcfea080f2c285fc8'  // tiann main, not a release
}
const root = resolve(import.meta.dir, '../..')
const output = join(root, 'hub/src/store/__fixtures__/lineage')
const temp = mkdtempSync(join(tmpdir(), 'hapi-schema-fixtures-'))
const bin = { maxBuffer: 64 * 1024 * 1024, cwd: root }
process.env.HAPI_HOME = temp
process.env.HAPI_MFA_KEY_FILE = join(temp, 'unused-key')

async function getStore(rev: keyof typeof revisions) {
    const dir = join(temp, rev)
    mkdirSync(dir)
    const files = execFileSync('git', ['archive', revisions[rev], 'hub/src', 'hub/package.json',
        'hub/tsconfig.json', 'shared/src', 'shared/package.json', 'tsconfig.base.json'], bin)
    execFileSync('tar', ['-xf', '-', '-C', dir], { input: files })
    const deps = join(dir, 'hub/node_modules')
    mkdirSync(join(deps, '@hapi'), { recursive: true })
    for (const name of readdirSync(join(root, 'hub/node_modules'))) {
        if (!name.startsWith('.') && name !== '@hapi') {
            symlinkSync(join(root, 'hub/node_modules', name), join(deps, name), 'dir')
        }
    }
    symlinkSync(join(dir, 'shared'), join(deps, '@hapi/protocol'), 'dir')
    symlinkSync(join(root, 'shared/node_modules'), join(dir, 'shared/node_modules'), 'dir')
    const mod = await import(pathToFileURL(join(dir, 'hub/src/store/index.ts')).href)
    return mod.Store
}

type ObjectRow = { name: string; sql: string }
function schema(db: Database): Map<string, string> {
    const rows = db.query<ObjectRow, []>(`
        SELECT name, sql FROM sqlite_schema
        WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
          AND name NOT IN (SELECT name FROM pragma_table_list WHERE type='shadow')
        ORDER BY rowid
    `).all()
    return new Map(rows.map(({ name, sql }) => [name, sql.replace(/\s+/g, ' ').trim()]))
}
function snapshot(name: string, sha: string, statements: string[]) {
    const body = statements.map(s => s.replace(/;?$/, ';')).join('\n')
    const data = '-- Generated by hub/scripts/generate-schema-fixtures.ts at ' + sha + '\n' + body + '\n'
    const path = join(output, name + '.sql')
    if (check) assert.equal(readFileSync(path, 'utf8'), data, 'Fixture drift: ' + name)
    else writeFileSync(path, data)
}

try {
    mkdirSync(output, { recursive: true })
    const base = new (await getStore('core39'))(':memory:')
    const initial = schema(base.db)
    snapshot('core39', revisions.core39, [...initial.values(), 'PRAGMA user_version=39'])
    const legacy = await getStore('fork41')
    let previous = initial
    for (const rev of ['fork40', 'fork41'] as const) {
        const fork = new (rev === 'fork41' ? legacy : await getStore(rev))(':memory:')
        const actual = schema(fork.db)
        const delta: string[] = []
        for (const [name, sql] of actual) {
            const before = previous.get(name)
            if (!before) delta.push(sql)
            else if (before !== sql) {
                assert(['push_subscriptions', 'fcm_devices'].includes(name))
                assert.equal(sql.replace('auth_device_id TEXT, ', ''), before)
                delta.push('ALTER TABLE ' + name + ' ADD COLUMN auth_device_id TEXT')
            }
        }
        for (const key of previous.keys()) assert(actual.has(key))
        const version = fork.db.query('PRAGMA user_version').get().user_version
        assert.equal(version, Number(rev.slice(-2)))
        snapshot(rev, revisions[rev], [...delta, 'PRAGMA user_version=' + version])
        previous = actual
        fork.close()
    }
    const Core = await getStore('core42')
    const steps = Object.assign(Object.create(Core.prototype), { db: base.db })
    const db = base.db as Database
    const exec = db.exec.bind(db)
    for (const version of [40, 41, 42]) {
        const ddl: string[] = []
        db.exec = ((sql: string) => {
            assert.match(sql.trim(), /^(ALTER TABLE|CREATE INDEX)/)
            ddl.push(sql.trim().replace(/\s+/g, ' '))
            return exec(sql)
        }) as typeof db.exec
        steps['migrateFromV' + (version - 1) + 'ToV' + version]()
        if (version === 42) steps.ensureUninvokedLocalMessageIndex()
        assert(ddl.length)
        snapshot('core' + version, revisions.core42, ddl)
    }
    const fresh = new Core(':memory:')
    for (const table of ['sessions', 'messages']) {
        const columns = (d: Database) => d.query('SELECT name,type FROM pragma_table_info(?) ORDER BY name').all(table)
        assert.deepEqual(columns(db), columns(fresh.db))
    }
    fresh.close()
    base.close()
    console.log(check ? 'Historical DDL snapshots match.' : 'Regenerated six DDL snapshots.')
    // Exercise the actual upstream constructor's schema method against generated data only.
    // Give it the detected effective version without writing an intermediate PRAGMA.
    for (const origin of origins) {
        const path = join(temp, origin + '.sqlite')
        createFixture(path, origin)
        for (let pass = 1; pass <= 2; pass++) {
            const db = new Database(path, { strict: true, readwrite: true })
            try {
                db.exec('PRAGMA foreign_keys=ON')
                initializeSchema(db, 42, from => {
                    const upstream = Object.assign(Object.create(Core.prototype), {
                        db, getUserVersion: () => from
                    })
                    upstream.initSchema()
                }, () => new MfaStore(db, path))
                assert.equal(versionOf(db), 42)
                assert.equal(db.query('SELECT * FROM senmora_migrations').all().length, 2)
                const rows = db.prepare('SELECT last_notify_status, last_notify_at, last_notify_note, blocked_ack_at, blocked_ack_reason, blocked_ack_key FROM sessions').all()
                assert.equal(rows.length, origin === 'empty' ? 0 : 1)
                assert.deepEqual(db.query('PRAGMA foreign_key_check').all(), [])
                assert.equal((db.query('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check, 'ok')
            } finally {
                db.close()
            }
        }
        console.log('PASS', origin, '=> core42 + extensions, 2 opens')
    }
    rehearseRestore(legacy, temp)
} finally {
    rmSync(temp, { recursive: true, force: true })
}
