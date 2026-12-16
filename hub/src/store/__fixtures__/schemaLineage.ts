import { Database } from 'bun:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const origins = ['empty', 'core39', 'core40', 'core41', 'core42', 'fork40', 'fork41'] as const
export type Origin = typeof origins[number]

function ddl(name: string): string {
    return readFileSync(join(import.meta.dir, 'lineage', name + '.sql'), 'utf8')
}

export function coreStep(db: Database, version: number): void {
    if (![40, 41, 42].includes(version)) throw new Error('Unknown historical migration')
    db.exec(ddl('core' + version))
}

export function versionOf(db: Database): number {
    return db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
}

export function createFixture(path: string, origin: Origin | 'interrupted'): void {
    const db = new Database(path, { create: true, readwrite: true, strict: true })
    try {
        if (origin === 'empty') return
        db.exec(ddl('core39'))
        db.exec(`
            INSERT INTO sessions(id, namespace, created_at, updated_at, seq)
            VALUES ('sample', 'default', 1, 2, 2);
            INSERT INTO messages(id, session_id, seq, content, created_at, local_id, invoked_at)
            VALUES ('history', 'sample', 1, '{"text":"history"}', 1, 'sent', 1),
                   ('pending', 'sample', 2, '{"text":"pending"}', 2, 'pending', NULL);
        `)
        if (origin.startsWith('core')) {
            for (let n = 40; n <= Number(origin.slice(-2)); n++) {
                coreStep(db, n)
                db.exec('PRAGMA user_version=' + n)
            }
            return
        }
        db.exec(ddl('fork40'))
        if (origin === 'fork41') db.exec(ddl('fork41'))
        if (origin === 'interrupted') {
            db.exec(ddl('fork41').split(';')[0]!) // Interrupted between the two push-table ALTERs.
        }
    } finally {
        db.close()
    }
}
