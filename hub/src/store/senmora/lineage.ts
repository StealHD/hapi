import { Database } from 'bun:sqlite'
import { ledgerSql, readLedger, steps, type ExtensionState } from './ledger'

const base = 39
const pushTables = ['push_subscriptions', 'fcm_devices']
const ledger = 'senmora_migrations'
type Objects = Map<string, string>
type Lineage = ExtensionState & { core: number }

function objects(db: Database): Objects {
    const rows = db.query<{ name: string; sql: string }, []>(
        "SELECT name, sql FROM sqlite_schema WHERE sql IS NOT NULL AND type IN ('table','index','view')"
    ).all()
    return new Map(rows.map(({ name, sql }) => [name.toLowerCase(), sql.replace(/\s+/g, ' ').trim()]))
}

// Compare extension tables including UNIQUE, CHECK, FK and primary key definitions.
// Derive the expected prefix from immutable DDL, independent of SQLite's SQL formatting.
const expected: Objects[] = []
function expectedShape(count: number): Objects {
    if (!expected[count]) {
        const reference = new Database(':memory:')
        try {
            reference.exec('CREATE TABLE push_subscriptions(id); CREATE TABLE fcm_devices(id)')
            reference.exec(ledgerSql)
            for (const step of steps.slice(0, count)) reference.exec(step.sql)
            const shape = objects(reference)
            for (const name of pushTables) shape.delete(name)
            expected[count] = shape
        } finally {
            reference.close()
        }
    }
    return expected[count]!
}

function columns(db: Database, table: string) {
    const rows = db.query<{ name: string; type: string; required: number; pk: number; dflt_value: string | null }, [string]>(
        'SELECT name, type, "notnull" AS required, pk, dflt_value FROM pragma_table_info(?)'
    ).all(table)
    return new Map(rows.map(row => [row.name, row]))
}

function checkExtension(db: Database, actual: Objects, count: number, recorded: boolean) {
    const want = expectedShape(count)
    for (const name of actual.keys()) {
        if (/^(senmora_|mfa_|hub_account)/.test(name) && !want.has(name)) {
            throw new Error('Unexpected Senmora schema object: ' + name)
        }
    }
    for (const name of expectedShape(steps.length).keys()) {
        if (name === ledger && !recorded) continue
        if (want.get(name) !== actual.get(name)) {
            throw new Error('Missing, unexpected or incompatible Senmora schema object: ' + name)
        }
    }
    for (const table of pushTables) {
        const col = columns(db, table).get('auth_device_id')
        if (count >= 2 ? (!col || col.type !== 'TEXT' || col.required || col.pk || col.dflt_value !== null) : !!col) {
            throw new Error('Invalid push association: ' + table + '.auth_device_id')
        }
    }
}

// The two forks assigned different meanings to 40 and 41. These are upstream
// fingerprints only. The current build must never add future core columns itself.
const notify = [
    [40, 'sessions', 'last_notify_status TEXT,last_notify_at INTEGER,last_notify_note TEXT'],
    [41, 'sessions', 'blocked_ack_at INTEGER,blocked_ack_reason TEXT'],
    [42, 'sessions', 'last_notify_cleared_at INTEGER,last_notify_updated_at INTEGER,last_notify_received_at INTEGER,last_notify_cleared_author_at INTEGER,blocked_ack_key TEXT'],
    [42, 'messages', 'swept_at INTEGER,received_at INTEGER,agent_delivered INTEGER']
] as const

function coreShape(db: Database, actual: Objects, version: number, complete: boolean) {
    if (version < base) return
    // Verify the v39 boundary before attributing a database to either branch.
    for (const [table, names] of Object.entries({
        sessions: ['id', 'namespace', 'metadata', 'content_revision', 'last_user_message_at'],
        messages: ['session_id', 'seq', 'invoked_at', 'scheduled_at', 'delivery_state'],
        passkey_credentials: ['id', 'namespace', 'token_fingerprint', 'public_key'],
        session_receipts: ['child_session_id', 'parent_session_id', 'task_local_id', 'state'],
        fcm_devices: ['namespace', 'device_id', 'preferences_json'],
        push_subscriptions: ['namespace', 'endpoint']
    })) {
        if (!actual.has(table)) throw new Error('SQLite schema is missing required tables (' + table + ')')
        const found = columns(db, table)
        for (const name of names) {
            if (!found.has(name)) throw new Error('Missing upstream column ' + table + '.' + name)
        }
    }
    for (const [name, target] of Object.entries({
        idx_session_receipts_child: 'session_receipts(child_session_id, state)',
        idx_session_receipts_parent: 'session_receipts(parent_session_id, state)',
        idx_passkey_credentials_namespace: 'passkey_credentials(namespace, created_at)'
    })) {
        const sql = actual.get(name)
        if (sql?.replace(/\s+/g, '') !== ('CREATE INDEX ' + name + ' ON ' + target).replace(/\s+/g, '')) {
            throw new Error('Missing or incompatible upstream index ' + name)
        }
    }
    const tables = { sessions: columns(db, 'sessions'), messages: columns(db, 'messages') }
    for (const [v, table, spec] of notify) {
        for (const definition of spec.split(',')) {
            const [name, type] = definition.split(' ')
            const col = tables[table].get(name!)
            if (version >= v ? !col || col.type !== type || col.pk || col.required || col.dflt_value !== null : !!col) {
                throw new Error('Conflicting upstream schema v' + version + ': ' + table + '.' + name)
            }
        }
    }
    // v42 also repairs this unversioned index on reopen. Check after upstream initialization.
    if (complete && version >= 42 && actual.get('idx_messages_uninvoked_local') !==
        'CREATE INDEX idx_messages_uninvoked_local ON messages(session_id, seq) WHERE invoked_at IS NULL AND local_id IS NOT NULL') {
        throw new Error('Missing upstream index idx_messages_uninvoked_local')
    }
}

export function inspectLineage(db: Database, complete = false): Lineage {
    const header = db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
    const actual = objects(db)
    if (header === 0 && actual.size && !actual.has('sessions') && !actual.has('machines')) {
        throw new Error('Unrecognized unversioned SQLite database')
    }
    let core = header
    let recorded = 0
    let present = 0
    let legacyHeader: number | null = null

    if (actual.has(ledger)) {
        if (actual.get(ledger) !== expectedShape(0).get(ledger)) throw new Error('Invalid Senmora ledger schema')
        const history = readLedger(db)
        recorded = present = history.count
        legacyHeader = history.legacyHeader
        // Never lower a legacy header while running on the upstream v39 baseline.
        // Once the official ladder advances, the physical schema distinguishes it.
        if (legacyHeader === header && !columns(db, 'sessions').has('last_notify_status')) core = base
    } else if ((header === 40 || header === 41) && actual.has('hub_accounts')) {
        core = base
        legacyHeader = header
        present = header - base
    }
    checkExtension(db, actual, present, recorded > 0)
    coreShape(db, actual, core, complete)
    return { core, recorded, present, legacyHeader }
}

export function assertCurrentSchema(db: Database, target: number): void {
    const state = inspectLineage(db, true)
    if (state.core !== target || state.recorded !== steps.length) {
        throw new Error('Start the matching Hub on this database before accessing its extensions.')
    }
}
