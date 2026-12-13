import type { MemberAction } from '@hapi/protocol/apiTypes'
import type { Database } from 'bun:sqlite'
import { createHash, randomBytes, randomUUID } from 'node:crypto'

export const ACCOUNT_TABLE_SQL = `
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

type Account = {
    id: number
    username: string
    namespace: string
    status: 'active' | 'disabled'
    authVersion: number
    createdAt: number
    lastActiveAt: number | null
}

const fields = 'id, username, namespace, status, auth_version AS authVersion, created_at AS createdAt, last_active_at AS lastActiveAt'
const digest = (key: string) => createHash('sha256').update(key).digest('hex')
const generateKey = () => 'hm_' + randomBytes(32).toString('base64url')

// Only member accounts live here. The pre-existing owner is never a mutable row.
export class AccountStore {
    private readonly listeners = new Set<(namespace: string) => void>()

    constructor(private readonly db: Database) {}

    onRevoke(fn: (namespace: string) => void): () => void {
        this.listeners.add(fn)
        return () => this.listeners.delete(fn)
    }

    list(): Account[] {
        return this.db.query<Account, []>(`SELECT ${fields} FROM hub_accounts ORDER BY created_at, id`).all()
    }

    private record(id: number, action: 'create' | MemberAction): void {
        this.db.query('INSERT INTO hub_account_events(account_id, action, created_at) VALUES (?, ?, ?)').run(id, action, Date.now())
    }

    create(username: string): { id: number; key: string } | null {
        return this.db.transaction(() => {
            const namespace = 'member-' + randomUUID()
            // Never attach an old suffix-based space (even when names match).
            for (const table of ['sessions', 'machines', 'users', 'passkey_credentials', 'push_subscriptions', 'fcm_devices']) {
                if (this.db.query(`SELECT 1 FROM ${table} WHERE namespace = ? LIMIT 1`).get(namespace)) {
                    throw new Error('Namespace already in use')
                }
            }
            // Owner ids use at most 48 bits. Keep ids exactly representable in JS.
            const id = 2 ** 48 + randomBytes(6).readUIntBE(0, 6)
            const key = generateKey()
            const result = this.db.query(`
                INSERT INTO hub_accounts(id, username, namespace, key_hash, created_at)
                VALUES (?, ?, ?, ?, ?) ON CONFLICT(username) DO NOTHING
            `).run(id, username, namespace, digest(key), Date.now())
            if (!result.changes) return null
            // Existing accounts opt in individually. New accounts on a protected Hub
            // must finish enrollment before their first login, including CLI access.
            this.db.run(`INSERT INTO mfa_accounts(ns, required) SELECT ?,1 FROM mfa_accounts
                WHERE ns='default' AND required=1`, [namespace])
            this.record(id, 'create')
            return { id, key }
        })()
    }

    change(id: number, action: MemberAction): { key?: string } | null {
        const result = this.db.transaction(() => {
            const account = this.db.query<Account, [number]>(`SELECT ${fields} FROM hub_accounts WHERE id = ?`).get(id)
            if (!account) return null
            const key = action === 'reset-key' ? generateKey() : undefined
            const status = action === 'enable' ? 'active' : action === 'disable' ? 'disabled' : account.status
            const revoke = Boolean(key) || (status === 'disabled' && status !== account.status)
            this.db.query(`
                UPDATE hub_accounts SET status = ?, key_hash = COALESCE(?, key_hash),
                    auth_version = auth_version + ? WHERE id = ?
            `).run(status, key ? digest(key) : null, Number(revoke), id)
            this.record(id, action)
            return { key, namespace: account.namespace, revoke }
        })()
        if (!result) return null
        if (result.revoke) {
            for (const fn of this.listeners) fn(result.namespace)
        }
        return result.key ? { key: result.key } : {}
    }

    authenticate(key: string): Account | null {
        const account = this.db.query<Account, [string]>(`
            SELECT ${fields} FROM hub_accounts WHERE key_hash = ? AND status = 'active'
        `).get(digest(key))
        if (account) this.touch(account)
        return account
    }

    memberId(namespace: string): number | undefined {
        return this.db.query<{ id: number }, [string]>(
            "SELECT id FROM hub_accounts WHERE namespace = ? AND status = 'active'"
        ).get(namespace)?.id
    }

    isCurrent(namespace: string, id: number, version: number): boolean {
        const account = this.db.query<Account, [number, string, number]>(`
            SELECT ${fields} FROM hub_accounts WHERE id = ? AND namespace = ?
                AND auth_version = ? AND status = 'active'
        `).get(id, namespace, version)
        if (account) this.touch(account)
        return Boolean(account)
    }

    private touch(account: Account): void {
        const now = Date.now()
        if (account.lastActiveAt === null || now - account.lastActiveAt >= 60_000) {
            this.db.query('UPDATE hub_accounts SET last_active_at = ? WHERE id = ?').run(now, account.id)
        }
    }
}
