import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { steps } from '../src/store/senmora/ledger'
import lock from '../src/store/senmora/schema-lock.json'

const root = resolve(import.meta.dir, '../..')
const storePath = 'hub/src/store/index.ts'
const lockPath = 'hub/src/store/senmora/schema-lock.json'
const migrationPath = 'hub/src/store/senmora/migrations.ts'
type Entry = { id: string; checksum: string }

function git(...args: string[]) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function revision(sha: string): string {
    if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected full commit SHA')
    git('merge-base', '--is-ancestor', sha, 'HEAD')
    return sha
}

export function verifyHistory(expected: readonly Entry[], current: readonly Entry[], allowAppend = false) {
    if (current.length < expected.length || (!allowAppend && current.length !== expected.length)) {
        throw new Error(lockPath + ': missing or unreviewed migration. Append new migrations and lock their checksums.')
    }
    for (const [i, { id, checksum }] of expected.entries()) {
        if (current[i]?.id !== id || current[i]?.checksum !== checksum) {
            throw new Error(migrationPath + ': historical migration changed at ' + id)
        }
    }
}

function schemaRegion(source: string) {
    const start = source.indexOf('    private initSchema(')
    const tables = source.match(/const REQUIRED_TABLES = \[[\s\S]*?\] as const/)
    if (start < 0 || !tables) throw new Error(storePath + ': review upstream Store layout')
    return (tables[0] + '\n' + source.slice(start)).replaceAll('\r\n', '\n').trim()
}

// Keep the upstream ladder identical. The fork wraps it in one transaction, so
// the v1 rename fallback uses a savepoint, and the start is the detected lineage.
function wrappedCore(source: string) {
    return source.replaceAll('\r\n', '\n')
        .replace('private initSchema(): void {\n        const currentVersion = this.getUserVersion()\n',
            'private initSchema(currentVersion = this.getUserVersion()): string | undefined {')
        .replace('console.log(`[Store] Database schema migration complete (${versions}).`)', 'return versions')
        .replaceAll("this.db.exec('BEGIN')", "this.db.exec('SAVEPOINT rename_machine_state')")
        .replaceAll("this.db.exec('COMMIT')", "this.db.exec('RELEASE rename_machine_state')")
        .replaceAll("this.db.exec('ROLLBACK')", "this.db.exec('ROLLBACK TO rename_machine_state; RELEASE rename_machine_state')")
}

export function verifyCore(upstream: string, candidate: string, version: number) {
    const declaration = /export const SCHEMA_VERSION: number = (\d+)\b/
    if (Number(upstream.match(declaration)?.[1]) !== version || Number(candidate.match(declaration)?.[1]) !== version) {
        throw new Error(storePath + ': SCHEMA_VERSION diverges from approved upstream v' + version)
    }
    const expected = schemaRegion(wrappedCore(upstream)).split('\n')
    const actual = schemaRegion(candidate).split('\n')
    if (expected.length !== actual.length || expected.some((line, i) => line !== actual[i])) {
        const i = expected.findIndex((line, n) => line !== actual[n])
        const line = Math.max(0, i < 0 ? expected.length : i)
        throw new Error(storePath + ': upstream migration conflict near ' + (expected[line] ?? '<end>').trim())
    }
}

if (import.meta.main) {
    const candidate = readFileSync(resolve(root, storePath), 'utf8')
    const reviewed = revision(lock.upstream)
    verifyCore(git('show', reviewed + ':' + storePath), candidate, lock.version)
    const integrated = process.env.SCHEMA_UPSTREAM_SHA
    if (integrated && integrated !== reviewed) {
        // A release that changed the ladder must be reconciled before promotion.
        verifyCore(git('show', revision(integrated) + ':' + storePath), candidate, lock.version)
    }
    verifyHistory(lock.extensions, steps)
    const prior = process.env.SCHEMA_BASE_SHA
    if (prior && !/^0+$/.test(prior)) {
        const base = revision(prior)
        if (git('ls-tree', '--name-only', base, '--', lockPath)) {
            const previous = JSON.parse(git('show', base + ':' + lockPath)) as typeof lock
            verifyHistory(previous.extensions, lock.extensions, true)
        }
    }
    console.log('Verified upstream schema v' + lock.version + ' and ' + steps.length + ' Senmora migrations')
}
