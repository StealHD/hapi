import { Database } from 'bun:sqlite'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { MfaStore } from './store/mfaStore'
import { SCHEMA_VERSION } from './store'
import { assertCurrentSchema } from './store/senmora/lineage'

// An operator must already have local access to the Hub database. Do not
// initialize another Hub, create a default token, or migrate a running server.
export function issueOwnerActivation() {
    const home = process.env.HAPI_HOME?.replace(/^~/, homedir()) || join(homedir(), '.hapi')
    const path = process.env.DB_PATH?.replace(/^~/, homedir()) || join(home, 'hapi.db')
    const db = new Database(path, { readwrite: true, create: false, strict: true })
    try {
        db.exec('PRAGMA busy_timeout=5000')
        assertCurrentSchema(db, SCHEMA_VERSION)
        return new MfaStore(db, path).activation('default')
    } finally {
        db.close()
    }
}
