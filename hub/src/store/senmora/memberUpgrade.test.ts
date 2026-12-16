import { expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCHEMA_VERSION, Store } from '../index'
import { createFixture } from '../__fixtures__/schemaLineage'

it('migrates v39 without assigning old spaces, persists only digests and preserves histories and audit records', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hapi-migration-v40-'))
    const path = join(dir, 'test.db')
    try {
        createFixture(path, 'core39')
        const before = new Database(path)
        before.exec("INSERT INTO sessions(id, namespace, created_at, updated_at) VALUES('private', 'alice', 1, 1)")
        before.close()

        const upgraded = new Store(path)
        expect(upgraded.messages.getAllMessages('sample')).toHaveLength(2)
        expect(upgraded.sessions.getSessionByNamespace('private', 'alice')).not.toBeNull()
        expect(upgraded.accounts.list()).toHaveLength(0)
        const { key, id } = upgraded.accounts.create('alice')!
        const account = upgraded.accounts.authenticate(key)!
        expect(account.namespace).not.toBe('alice')
        expect(upgraded.sessions.getSessionByNamespace('private', account.namespace)).toBeNull()
        upgraded.accounts.change(id, 'disable')
        upgraded.close()

        const reopened = new Store(path)
        expect(reopened.accounts.authenticate(key)).toBeNull()
        reopened.accounts.change(id, 'enable')
        expect(reopened.accounts.authenticate(key)?.namespace).toBe(account.namespace)
        expect(reopened.accounts.isCurrent(account.namespace, id, account.authVersion)).toBe(false)
        const next = reopened.accounts.change(id, 'reset-key')!.key!
        expect(reopened.accounts.authenticate(key)).toBeNull()
        expect(reopened.accounts.authenticate(next)?.id).toBe(id)
        reopened.close()

        const db = new Database(path, { readonly: true })
        expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: SCHEMA_VERSION })
        const rows = db.query('SELECT * FROM hub_accounts').all()
        const events = db.query('SELECT * FROM hub_account_events ORDER BY id').all() as { action: string }[]
        expect(events.map(e => e.action)).toEqual(['create', 'disable', 'enable', 'reset-key'])
        for (const sensitive of [key, next]) expect(JSON.stringify({ rows, events })).not.toContain(sensitive)
        db.close()
    } finally {
        rmSync(dir, { force: true, recursive: true })
    }
})
