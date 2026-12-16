// Append-only. The checksum covers all DDL, including additions to upstream tables.
// Existing names predate the senmora_ prefix and are retained to preserve data.
const ACCOUNT_TABLE_SQL = `
    CREATE TABLE IF NOT EXISTS hub_accounts (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        namespace TEXT NOT NULL UNIQUE CHECK(namespace <> 'default'),
        key_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled')),
        auth_version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        last_active_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS hub_account_events (
        id INTEGER PRIMARY KEY,
        account_id INTEGER NOT NULL REFERENCES hub_accounts(id),
        action TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
`

const MFA_TABLE_SQL = `
    CREATE TABLE IF NOT EXISTS mfa_accounts(
        ns TEXT PRIMARY KEY, required INTEGER NOT NULL DEFAULT 0,
        seed TEXT, last_step INTEGER NOT NULL DEFAULT -1,
        activation TEXT, activation_until INTEGER, generation INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mfa_devices(
        id TEXT PRIMARY KEY, ns TEXT NOT NULL, uid INTEGER NOT NULL,
        version TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
        created INTEGER NOT NULL, seen INTEGER NOT NULL, expiry INTEGER,
        spki TEXT, token_hash TEXT UNIQUE, machine TEXT
    );
    CREATE INDEX IF NOT EXISTS mfa_devices_ns ON mfa_devices(ns);
    CREATE TABLE IF NOT EXISTS mfa_challenges(
        id TEXT PRIMARY KEY, ns TEXT NOT NULL, kind TEXT NOT NULL,
        version TEXT NOT NULL, expiry INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mfa_challenges_expiry ON mfa_challenges(expiry);
    CREATE TABLE IF NOT EXISTS mfa_recovery(ns TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(ns, hash));
    CREATE TABLE IF NOT EXISTS mfa_limits(scope TEXT PRIMARY KEY, attempts INTEGER NOT NULL, until_ms INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mfa_events(
        ns TEXT NOT NULL, at INTEGER NOT NULL, action TEXT NOT NULL,
        ip TEXT NOT NULL, result TEXT NOT NULL, device TEXT
    );
    CREATE INDEX IF NOT EXISTS mfa_events_ns ON mfa_events(ns, at);
`

export const migrations = [
    { id: '001_accounts', sql: ACCOUNT_TABLE_SQL },
    {
        id: '002_mfa_push',
        sql: MFA_TABLE_SQL + `
            ALTER TABLE push_subscriptions ADD COLUMN auth_device_id TEXT;
            ALTER TABLE fcm_devices ADD COLUMN auth_device_id TEXT;
        `
    }
] as const
