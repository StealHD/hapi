import { expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { verifyCore, verifyHistory } from './check-schema'
import { steps } from '../src/store/senmora/ledger'
import lock from '../src/store/senmora/schema-lock.json'

const current = readFileSync(join(import.meta.dir, '../src/store/index.ts'), 'utf8')
const version = lock.version

it('rejects fork-only core versions and same-number step replacements', () => {
    const bad = current.replace('SCHEMA_VERSION: number = ' + version, 'SCHEMA_VERSION: number = ' + (version + 1))
    expect(() => verifyCore(current, bad, version)).toThrow('SCHEMA_VERSION')
    const wrongStep = current.replace('38: () => this.migrateFromV38ToV39()', '38: () => this.createAccounts()')
    expect(() => verifyCore(current, wrongStep, version)).toThrow('migration conflict')
    const missingColumn = current.replace('last_user_message_at INTEGER', 'removed INTEGER')
    expect(() => verifyCore(current, missingColumn, version)).toThrow('migration conflict')
})

it('accepts an upstream step on both sides only after the baseline is reviewed', () => {
    const future = current.replace('SCHEMA_VERSION: number = ' + version, 'SCHEMA_VERSION: number = ' + (version + 1))
        .replace('const stepMigrations: Record<number, () => void> = {',
            'const stepMigrations: Record<number, () => void> = {\n            ' + version + ': () => this.nextCoreStep(),')
    expect(() => verifyCore(future, current, version)).toThrow('SCHEMA_VERSION')
    expect(() => verifyCore(future, future, version + 1)).not.toThrow()
})

it('accepts append-only history and catches a matching re-write of migration and lock', () => {
    const next = [...lock.extensions.map(row => ({ ...row })), { id: '003_sample', checksum: 'sample' }]
    expect(() => verifyHistory(lock.extensions, steps)).not.toThrow()
    expect(() => verifyHistory(lock.extensions, next, true)).not.toThrow()
    expect(() => verifyHistory(lock.extensions, next)).toThrow('unreviewed')
    expect(() => verifyHistory(lock.extensions, next.slice(1), true)).toThrow('001_accounts')
    next[0]!.checksum = 'rewritten'
    expect(() => verifyHistory(lock.extensions, next, true)).toThrow('001_accounts')
})
