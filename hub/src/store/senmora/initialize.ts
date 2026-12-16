import type { Database } from 'bun:sqlite'
import { applyExtensions } from './ledger'
import { assertCurrentSchema, inspectLineage } from './lineage'

// Called before exposing any store. Use the original upstream ladder in a single
// immediate transaction with extensions and validation of the separate MFA key.
export function initializeSchema<T>(
    db: Database,
    target: number,
    initializeCore: (from: number) => void,
    validate: () => T
): T {
    return db.transaction(() => {
        const state = inspectLineage(db)
        if (state.legacyHeader && target !== 39 && target < state.legacyHeader) {
            throw new Error('Cannot lower a legacy Senmora schema header')
        }
        initializeCore(state.core)
        applyExtensions(db, state)
        assertCurrentSchema(db, target)
        return validate()
    }).immediate()
}
