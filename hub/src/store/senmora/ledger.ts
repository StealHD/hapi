import { createHash } from 'node:crypto'
import type { Database } from 'bun:sqlite'
import { migrations } from './migrations'

export const ledgerSql = `
    CREATE TABLE senmora_migrations (
        id TEXT PRIMARY KEY NOT NULL,
        checksum TEXT NOT NULL,
        applied_at INTEGER NOT NULL,
        legacy_header INTEGER CHECK(legacy_header IN (40, 41))
    )
`

type Migration = { id: string; sql: string }
type RecordRow = { id: string; checksum: string; applied_at: number; legacy_header: number | null }

export function manifest(entries: readonly Migration[]) {
    return entries.map(({ id, sql }, index) => {
        if (!/^\d{3}_[a-z][a-z0-9_]*$/.test(id) || Number(id.slice(0, 3)) !== index + 1) {
            throw new Error('Invalid or duplicate Senmora migration ID: ' + id)
        }
        const checksum = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex')
        return { id, sql, checksum }
    })
}

export const steps = manifest(migrations)

// A legitimate previous version is an exact prefix, never a set of arbitrary IDs.
export function readLedger(db: Database) {
    const rows = db.query<RecordRow, []>(
        'SELECT id, checksum, applied_at, legacy_header FROM senmora_migrations ORDER BY id'
    ).all()
    if (rows.length < 2) throw new Error('Incomplete Senmora migration ledger')
    for (const [i, row] of rows.entries()) {
        const step = steps[i]
        if (!step || row.id !== step.id || row.checksum !== step.checksum ||
            !Number.isSafeInteger(row.applied_at) || row.applied_at <= 0 ||
            (i !== 0 && row.legacy_header !== null)) {
            throw new Error('Senmora migration history mismatch at step ' + (i + 1))
        }
    }
    return { count: rows.length, legacyHeader: rows[0]!.legacy_header }
}

export type ExtensionState = {
    recorded: number
    present: number
    legacyHeader: number | null
}

// The caller owns the transaction and has already checked the actual structure.
// A complete pre-ledger migration is adopted without replaying its SQL.
export function applyExtensions(db: Database, state: ExtensionState, plan = steps): void {
    if (!db.inTransaction) throw new Error('Senmora migrations require a transaction')
    if (state.recorded === 0) db.exec(ledgerSql)
    for (let i = state.recorded; i < plan.length; i++) {
        const step = plan[i]!
        if (i >= state.present) db.exec(step.sql)
        db.run('INSERT INTO senmora_migrations(id, checksum, applied_at, legacy_header) VALUES(?,?,?,?)',
            [step.id, step.checksum, Date.now(), i === 0 ? state.legacyHeader : null])
    }
}
