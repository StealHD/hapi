import type { Database } from 'bun:sqlite'
import { randomBytes, randomUUID } from 'node:crypto'
import type { SecurityOverview, TrustedDevice } from '@hapi/protocol/apiTypes'
import { getConfiguration } from '../configuration'
import { base32, checkSignature, digest, recoveryCodes, SeedEncryption, ticket, validStep } from './mfaCrypto'

export const MFA_TABLE_SQL = `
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

const MINUTE = 60_000
const TRUST_MS = 30 * 24 * 60 * MINUTE
export type Identity = { namespace: string; userId: number; authVersion?: number; firstName?: string }
export type Login = Identity & { machineId?: string; telegramId?: string; previous?: string; passkeyId?: string }
export type Browser = { deviceName: string; publicKey: string }
type Setup = Identity & { seed: string }
type Confirmation = Setup & { step: number; hashes: string[] }
type Challenges = { enroll: Identity; setup: Setup; confirm: Confirmation; login: Login; refresh: { id: string } }
type DeviceRow = {
    id: string; ns: string; uid: number; version: string; kind: 'web' | 'runner'
    name: string; created: number; seen: number; expiry: number | null; machine: string | null; spki: string | null
}
type Account = { required: number; seed: string | null; last_step: number; activation: string | null; activation_until: number | null; generation: number }

export class MfaError extends Error {
    constructor(message: string, readonly status: 400 | 401 | 403 | 404 | 429 = 403) { super(message) }
}

export class MfaStore {
    private readonly encryption: SeedEncryption
    private readonly connections = new Map<string, number>()
    private readonly listeners = new Set<(ns: string, id?: string) => void>()

    constructor(private readonly db: Database, path: string) {
        const memory = path === ':memory:' || path.startsWith('file::memory:')
        this.encryption = new SeedEncryption(memory ? null : process.env.HAPI_MFA_KEY_FILE || path + '.mfa-key')
        // Never silently generate a new key on restore of a protected database.
        for (const row of db.query<{ ns: string; seed: string }, []>('SELECT ns, seed FROM mfa_accounts WHERE seed IS NOT NULL').all()) {
            this.encryption.open(row.ns, row.seed)
        }
    }

    private account(ns: string) {
        return this.db.query<Account, [string]>('SELECT * FROM mfa_accounts WHERE ns = ?').get(ns)
    }
    required(ns: string) { return Boolean(this.account(ns)?.required) }
    generation(ns: string) {
        return this.db.query<{ generation: number }, [string]>('SELECT generation FROM mfa_accounts WHERE ns=?').get(ns)?.generation ?? 0
    }
    enabled(ns: string) { return Boolean(this.account(ns)?.seed) }

    // First enrollment only. Disabling verification does not erase its history.
    canSelfEnroll(ns: string): boolean {
        if (ns === 'default') return false
        const row = this.account(ns)
        return !row?.seed && !row?.generation && this.version(ns) !== null
    }

    // A device cannot survive a change of the underlying key or account status.
    private version(ns: string): string | null {
        if (ns === 'default') {
            const key = getConfiguration().cliApiToken
            // Store a domain-separated rotation tag, not a copy of the Hub's verifier.
            return digest('hapi-device:' + (typeof key === 'string' ? digest(key) : key.sha256))
        }
        const row = this.db.query<{ v: number }, [string]>(
            "SELECT auth_version AS v FROM hub_accounts WHERE namespace = ? AND status = 'active'"
        ).get(ns)
        return row ? String(row.v) : null
    }

    private current(ns: string): string {
        const version = this.version(ns)
        if (!version) throw new MfaError('device_revoked', 401)
        return version
    }

    onRevoke(fn: (namespace: string, deviceId?: string) => void) {
        this.listeners.add(fn)
        return () => this.listeners.delete(fn)
    }

    // Count live connections rather than guessing presence from IP or last access.
    trackConnection(id: string) {
        this.connections.set(id, (this.connections.get(id) ?? 0) + 1)
        let closed = false
        return () => {
            if (closed) return
            closed = true
            const remaining = (this.connections.get(id) ?? 1) - 1
            if (remaining) this.connections.set(id, remaining)
            else this.connections.delete(id)
        }
    }

    private publish(ns: string, id?: string) {
        for (const fn of this.listeners) fn(ns, id)
    }

    private clearTrust(ns: string) {
        this.db.run('DELETE FROM mfa_devices WHERE ns=?', [ns])
        this.db.run('DELETE FROM mfa_challenges WHERE ns=?', [ns])
        this.db.run('UPDATE mfa_accounts SET activation=NULL,activation_until=NULL WHERE ns=?', [ns])
    }

    invalidate(ns: string) {
        this.db.transaction(() => this.clearTrust(ns))()
        this.publish(ns)
    }

    audit(ns: string, ip: string, action: string, result = 'ok', device?: string) {
        this.db.run('INSERT INTO mfa_events(ns, at, action, ip, result, device) VALUES(?,?,?,?,?,?)',
            [ns, Date.now(), action, ip, result, device ?? null])
        this.db.run('DELETE FROM mfa_events WHERE ns=? AND rowid IN (SELECT rowid FROM mfa_events WHERE ns=? ORDER BY at DESC,rowid DESC LIMIT -1 OFFSET 500)', [ns, ns])
    }

    activation(ns: string, ip = 'local') {
        const activationCode = ticket()
        const expiresAt = Date.now() + 30 * MINUTE
        this.db.transaction(() => {
            this.db.run(`INSERT INTO mfa_accounts(ns,activation,activation_until) VALUES(?,?,?)
                ON CONFLICT(ns) DO UPDATE SET activation=excluded.activation,activation_until=excluded.activation_until`,
                [ns, digest(activationCode), expiresAt])
            this.db.run("DELETE FROM mfa_challenges WHERE ns=? AND kind IN ('enroll','setup','confirm')", [ns])
            this.audit(ns, ip, 'activation')
        })()
        return { activationCode, expiresAt }
    }

    private put<K extends keyof Challenges>(ns: string, kind: K, payload: Challenges[K], minutes: number) {
        const id = ticket()
        const now = Date.now()
        this.db.run('DELETE FROM mfa_challenges WHERE expiry<=?', [now])
        this.db.run(`INSERT INTO mfa_challenges(id,ns,kind,version,expiry,payload) VALUES(?,?,?,?,?,?)`,
            [digest(id), ns, kind, this.current(ns), now + minutes * MINUTE, JSON.stringify(payload)])
        // Isolate the queues so login requests cannot evict an in-progress enrollment.
        this.db.run(`DELETE FROM mfa_challenges WHERE rowid IN (SELECT rowid FROM mfa_challenges
            WHERE ns=? AND kind=? ORDER BY rowid DESC LIMIT -1 OFFSET 128)`, [ns, kind])
        return id
    }

    private read<K extends keyof Challenges>(id: string, kind: K): Challenges[K] {
        const row = this.db.query<{ ns: string; version: string; payload: string }, [string, string, number]>(
            'SELECT ns,version,payload FROM mfa_challenges WHERE id=? AND kind=? AND expiry>?'
        ).get(digest(id), kind, Date.now())
        if (!row || row.version !== this.version(row.ns)) throw new MfaError('challenge_expired', 401)
        return JSON.parse(row.payload) as Challenges[K]
    }

    private consume(id: string) {
        if (!this.db.run('DELETE FROM mfa_challenges WHERE id=?', [digest(id)]).changes) throw new MfaError('challenge_expired', 401)
    }

    // Commit failed attempts too. Callers never wrap a failed verification in a rollback.
    private attempt<T>(ns: string, ip: string, action: string, test: () => T | null, error = 'invalid_code'): T {
        const now = Date.now()
        const scopes = ['account:' + ns, 'ip:' + ip]
        const value = this.db.transaction(() => {
            this.db.run('DELETE FROM mfa_limits WHERE until_ms<=?', [now])
            for (const scope of scopes) {
                if (this.db.query('SELECT 1 FROM mfa_limits WHERE scope=? AND attempts>=5').get(scope)) {
                    throw new MfaError('rate_limited', 429)
                }
            }
            const result = test()
            if (result !== null) {
                this.db.run('DELETE FROM mfa_limits WHERE scope IN (?,?)', scopes)
            } else {
                for (const scope of scopes) {
                    this.db.run(`INSERT INTO mfa_limits VALUES(?,1,?) ON CONFLICT(scope) DO UPDATE
                        SET attempts=attempts+1,until_ms=excluded.until_ms`, [scope, now + 15 * MINUTE])
                }
                this.audit(ns, ip, action, 'failed')
            }
            return result
        }).immediate()
        if (value === null) throw new MfaError(error)
        return value
    }

    private useCode(ns: string, code: string) {
        const account = this.account(ns)
        if (!account?.seed) return null
        const step = validStep(this.encryption.open(ns, account.seed), code, account.last_step)
        if (step === null) return null
        const updated = this.db.run('UPDATE mfa_accounts SET last_step=? WHERE ns=? AND last_step<?', [step, ns, step])
        return updated.changes ? true : null
    }

    stepUp(ns: string, ip: string, code?: string) {
        if (!this.required(ns)) return
        if (!code) throw new MfaError('mfa_step_up_required')
        this.attempt(ns, ip, 'step_up', () => this.useCode(ns, code))
    }

    // The ticket is issued only after authenticating a mandatory-enrollment
    // member. Optional enrollment gets its identity from the signed-in route.
    firstSetup(source: string | Identity, ip: string) {
        return this.db.transaction(() => {
            const identity = typeof source === 'string' ? this.read(source, 'enroll') : source
            const ns = identity.namespace
            if (!this.canSelfEnroll(ns) || String(identity.authVersion) !== this.current(ns)) {
                throw new MfaError('invalid_activation')
            }
            if (typeof source === 'string') this.consume(source)
            // A second tab must not destroy a pending QR or confirmation. The
            // first successful enable revokes all competing challenges atomically.
            return this.createSetup(identity, ip, 'setup')
        }).immediate()
    }

    private createSetup(identity: Identity, ip: string, action: 'setup' | 'recovery') {
        const ns = identity.namespace
        const seed = randomBytes(20)
        const secret = base32(seed)
        const setupId = this.put(ns, 'setup', { ...identity, seed: this.encryption.seal(ns, seed) }, 10)
        this.audit(ns, ip, action)
        const label = encodeURIComponent(identity.firstName || ns)
        return { setupId, secret, uri: 'otpauth://totp/HAPI:' + label + '?secret=' + secret + '&issuer=HAPI&algorithm=SHA1&digits=6&period=30' }
    }

    setup(identity: Identity, proof: string, ip: string) {
        const ns = identity.namespace
        return this.attempt(ns, ip, 'setup', () => {
            const hash = digest(proof)
            const activated = this.db.run(`UPDATE mfa_accounts SET activation=NULL, activation_until=NULL
                WHERE ns=? AND activation=? AND activation_until>?`, [ns, hash, Date.now()]).changes
            const recovered = !activated && this.db.run('DELETE FROM mfa_recovery WHERE ns=? AND hash=?', [ns, hash]).changes
            if (!activated && !recovered && !this.useCode(ns, proof)) return null
            this.db.run("DELETE FROM mfa_challenges WHERE ns=? AND kind IN ('enroll','setup','confirm')", [ns])
            return this.createSetup(identity, ip, recovered ? 'recovery' : 'setup')
        }, 'invalid_activation')
    }

    confirm(id: string, code: string, ip: string) {
        const setup = this.read(id, 'setup')
        const ns = setup.namespace
        return this.attempt(ns, ip, 'confirm', () => {
            const step = validStep(this.encryption.open(ns, setup.seed), code, -1)
            if (step === null) return null
            const codes = recoveryCodes()
            this.consume(id)
            const confirmationId = this.put(ns, 'confirm', { ...setup, step, hashes: codes.map(digest) }, 10)
            return { confirmationId, recoveryCodes: codes }
        })
    }

    private setCodes(ns: string, hashes: string[]) {
        this.db.run('DELETE FROM mfa_recovery WHERE ns=?', [ns])
        for (const hash of hashes) this.db.run('INSERT INTO mfa_recovery VALUES(?,?)', [ns, hash])
    }

    regenerate(ns: string, ip: string) {
        const codes = recoveryCodes()
        this.db.transaction(() => {
            this.setCodes(ns, codes.map(digest))
            this.db.run("DELETE FROM mfa_challenges WHERE ns=? AND kind IN ('setup','confirm')", [ns])
            this.audit(ns, ip, 'recovery_codes')
        })()
        return codes
    }

    enable(id: string, browser: Browser, ip: string) {
        const session = this.db.transaction(() => {
            const data = this.read(id, 'confirm')
            const ns = data.namespace
            this.consume(id)
            this.clearTrust(ns)
            // Opt-in members may not have an MFA row until this commit.
            this.db.run(`INSERT INTO mfa_accounts(ns,required,seed,last_step,generation) VALUES(?,1,?,?,1)
                ON CONFLICT(ns) DO UPDATE SET required=1,seed=excluded.seed,last_step=excluded.last_step,
                generation=mfa_accounts.generation+1`, [ns, data.seed, data.step])
            this.setCodes(ns, data.hashes)
            this.audit(ns, ip, 'enable')
            return this.web(data, browser, ip)
        }).immediate()
        this.publish(session.namespace)
        return session
    }

    disable(ns: string, ip: string) {
        this.db.transaction(() => {
            this.clearTrust(ns)
            this.setCodes(ns, [])
            this.db.run('UPDATE mfa_accounts SET seed=NULL,last_step=-1,required=0,generation=generation+1 WHERE ns=?', [ns])
            this.audit(ns, ip, 'disable')
        })()
        this.publish(ns)
    }

    login(data: Login) {
        if (!this.enabled(data.namespace)) {
            const { namespace, userId, authVersion, firstName } = data
            if (authVersion && !data.machineId && this.canSelfEnroll(namespace)) {
                const enrollmentId = this.put(namespace, 'enroll', { namespace, userId, authVersion, firstName }, 5)
                return { error: 'mfa_enrollment_required', enrollmentId }
            }
            return { error: 'mfa_enrollment_required' }
        }
        return { error: 'mfa_required', challengeId: this.put(data.namespace, 'login', data, 5) }
    }

    private web(who: Identity, browser: Browser, ip: string) {
        const { namespace, userId, authVersion, firstName } = who
        const deviceId = randomUUID()
        const now = Date.now()
        const expiresAt = now + TRUST_MS
        this.db.run(`INSERT INTO mfa_devices(id,ns,uid,version,name,kind,created,seen,expiry,spki)
            VALUES(?,?,?,?,?,'web',?,?,?,?)`,
            [deviceId, namespace, userId, this.current(namespace), browser.deviceName, now, now, expiresAt, browser.publicKey])
        this.audit(namespace, ip, 'login', 'ok', deviceId)
        return { namespace, userId, authVersion, firstName, deviceId, expiresAt }
    }

    verify(id: string, code: string, input: Browser | { deviceName: string; machineId: string }, ip: string) {
        const login = this.read(id, 'login')
        const { namespace: ns, userId, machineId } = login
        if ((login.previous && !this.device(login.previous)) ||
            (login.passkeyId && !this.db.query('SELECT 1 FROM passkey_credentials WHERE id=? AND namespace=?').get(login.passkeyId, ns))) {
            throw new MfaError('challenge_expired', 401)
        }
        if (machineId ? !('machineId' in input && input.machineId === machineId) : !('publicKey' in input)) {
            throw new MfaError('challenge_mismatch', 400)
        }
        return this.attempt(ns, ip, 'login', () => {
            if (!this.useCode(ns, code)) return null
            this.consume(id)
            if ('machineId' in input) {
                const runnerToken = 'hr_' + ticket()
                const deviceId = randomUUID()
                const now = Date.now()
                this.db.run(`INSERT INTO mfa_devices(id,ns,uid,version,name,kind,created,seen,token_hash,machine)
                    VALUES(?,?,?,?,?,'runner',?,?,?,?)`,
                    [deviceId, ns, userId, this.current(ns), input.deviceName, now, now, digest(runnerToken), input.machineId])
                this.audit(ns, ip, 'runner', 'ok', deviceId)
                return { runnerToken, deviceId }
            }
            if (login.previous) this.db.run('DELETE FROM mfa_devices WHERE ns=? AND id=?', [ns, login.previous])
            return { ...this.web(login, input, ip), telegramId: login.telegramId }
        })
    }

    private device(id: string) {
        const row = this.db.query<DeviceRow, [string]>('SELECT * FROM mfa_devices WHERE id=?').get(id)
        if (!row || row.version !== this.version(row.ns) || !this.enabled(row.ns)) return null
        return row
    }

    deviceExpiry(id: string) {
        const row = this.device(id)
        return row ? row.expiry ?? Number.MAX_SAFE_INTEGER : null
    }

    private touch(row: DeviceRow) {
        if (row.seen < Date.now() - MINUTE) this.db.run('UPDATE mfa_devices SET seen=? WHERE id=?', [Date.now(), row.id])
    }

    validDevice(ns: string, id: string, kind: 'web' | 'runner' = 'web', touch = true) {
        const row = this.device(id)
        if (!row || row.ns !== ns || row.kind !== kind || (row.expiry !== null && row.expiry <= Date.now())) return false
        if (touch) this.touch(row)
        return true
    }

    runner(token: string) {
        if (!token.startsWith('hr_')) return null
        const row = this.db.query<DeviceRow, [string]>("SELECT * FROM mfa_devices WHERE token_hash=? AND kind='runner'").get(digest(token))
        if (!row || !row.machine || !this.validDevice(row.ns, row.id, 'runner')) return null
        return { namespace: row.ns, deviceId: row.id, machineId: row.machine, userId: row.uid,
            authVersion: row.ns === 'default' ? undefined : Number(row.version) }
    }

    challenge(id: string) {
        const row = this.device(id)
        if (!row?.spki) throw new MfaError('device_revoked', 401)
        return { challengeId: this.put(row.ns, 'refresh', { id }, 1) }
    }

    refresh(challenge: string, signature: string) {
        const { id } = this.read(challenge, 'refresh')
        this.consume(challenge)
        const row = this.device(id)
        if (!row?.spki || !row.expiry || !checkSignature(row.spki, challenge, signature)) throw new MfaError('device_revoked', 401)
        const account = this.db.query<{ username: string }, [string]>('SELECT username FROM hub_accounts WHERE namespace=?').get(row.ns)
        const who = { namespace: row.ns, userId: row.uid, authVersion: row.ns === 'default' ? undefined : Number(row.version),
            firstName: account?.username ?? 'Web User' }
        if (row.expiry <= Date.now()) return this.login({ ...who, previous: id })
        this.touch(row)
        return { ...who, deviceId: row.id, expiresAt: row.expiry }
    }

    revoke(ns: string, id: string, ip: string) {
        if (!this.db.run('DELETE FROM mfa_devices WHERE ns=? AND id=?', [ns, id]).changes) throw new MfaError('device_revoked', 404)
        this.audit(ns, ip, 'revoke', 'ok', id)
        this.publish(ns, id)
    }

    revokeOthers(ns: string, current: string, ip: string) {
        const ids = this.db.query<{ id: string }, [string, string]>('SELECT id FROM mfa_devices WHERE ns=? AND id<>?').all(ns, current)
        for (const { id } of ids) this.revoke(ns, id, ip)
    }

    overview(ns: string, current?: string): SecurityOverview {
        const row = this.db.query<{ count: number }, [string]>('SELECT COUNT(*) AS count FROM mfa_recovery WHERE ns=?').get(ns)
        const version = this.version(ns)
        const devices = this.db.query<DeviceRow, [string, number]>(
            'SELECT * FROM mfa_devices WHERE ns=? AND (expiry IS NULL OR expiry>?) ORDER BY seen DESC'
        ).all(ns, Date.now()).filter(d => d.version === version).map((d): TrustedDevice => ({
            id: d.id, name: d.name, kind: d.kind, createdAt: d.created, lastSeenAt: d.seen,
            // This authenticated request itself proves the current browser is
            // present, even if the page is still opening its first SSE stream.
            online: d.id === current || this.connections.has(d.id), expiresAt: d.expiry, current: d.id === current
        }))
        const events = this.db.query<SecurityOverview['events'][number], [string]>(
            'SELECT action,at,ip,result FROM mfa_events WHERE ns=? ORDER BY at DESC,rowid DESC LIMIT 30'
        ).all(ns)
        return { enabled: this.enabled(ns), canSelfEnroll: this.canSelfEnroll(ns), remainingCodes: row?.count ?? 0, devices, events }
    }
}
