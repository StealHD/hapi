import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { projectHomeCandidates, selectedProjectHome, configureProjects } from './projectPreferences'

const temporary: string[] = []
function folder() {
    const dir = mkdtempSync(join(tmpdir(), 'hapi-project-consent-'))
    temporary.push(dir)
    return dir
}
afterEach(() => {
    vi.unstubAllEnvs()
    temporary.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }))
})

describe('member project sync', () => {
    it('discovers CODEX_HOME, CC Switch and the default profile, preserving the order and removing duplicates', () => {
        const dir = folder()
        const fallback = join(dir, '.codex')
        expect(projectHomeCandidates(dir, {})).toEqual([fallback])
        mkdirSync(fallback)
        mkdirSync(join(dir, '.cc-switch'))
        const switched = join(dir, 'switched')
        writeFileSync(join(dir, '.cc-switch', 'settings.json'), JSON.stringify({ codexConfigDir: switched }))
        expect(projectHomeCandidates(dir, { CODEX_HOME: switched })).toEqual([switched, fallback])
        expect(projectHomeCandidates(dir, { CODEX_HOME: join(dir, 'custom') })).toEqual([join(dir, 'custom'), switched, fallback])
    })

    it('reuses the 1.2 local preference for the same member and Hub and honors revocation', async () => {
        const dir = folder()
        vi.stubEnv('HAPI_HOME', dir)
        vi.stubEnv('HAPI_SENMORA_CLIENT_TAG', 'client-v1.2.0')
        vi.stubEnv('HAPI_API_URL', 'https://hub.invalid')
        const token = 'fixture-member'
        expect(selectedProjectHome(token)).toBeNull()
        const account = createHash('sha256').update(JSON.stringify(['https://hub.invalid', token])).digest('hex')
        writeFileSync(join(dir, 'project-sync.json'), JSON.stringify({ directory: dir, account }))
        expect(selectedProjectHome(token)).toBe(dir)
        expect(selectedProjectHome('another-member')).toBeNull()
        vi.stubEnv('HAPI_API_URL', 'https://different.invalid')
        expect(selectedProjectHome(token)).toBeNull()
        vi.stubEnv('HAPI_API_URL', 'https://hub.invalid')
        await configureProjects(['disable'], dir)
        expect(selectedProjectHome(token)).toBeNull()
    })
})
