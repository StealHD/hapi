import { expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classify, installedSource, plan } from './runner-update-plan'

it('leaves a compatible Hub or Web release on the existing Runner', () => {
    expect(classify(['web/src/app.tsx', 'e2e/check.spec.ts', 'WORKLOG.md'])).toMatchObject({
        web: true, hub: false, decision: 'keep', checkOldRunnerCompatibility: false
    })
    expect(classify(['hub/src/startHub.ts'])).toMatchObject({ decision: 'keep', checkOldRunnerCompatibility: true })
    expect(classify(['other.tool']).decision).toBe('review')
})

it('does not turn a runtime, dependency or protocol change into an unattended switch', () => {
    for (const path of ['bun.lock', 'package.json', 'cli/src/index.ts', 'shared/src/schemas.ts', 'cli/tools/bun']) {
        expect(classify([path])).toMatchObject({ client: [path], decision: 'stage-only' })
    }
})

it('checks the actual executable and the source marker as a pair', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-plan-'))
    try {
        const source = 'a'.repeat(40)
        const exe = join(dir, 'binary')
        const launcher = join(dir, 'launcher')
        writeFileSync(exe, 'test')
        symlinkSync(exe, launcher)
        writeFileSync(join(dir, 'commit'), source)
        writeFileSync(join(dir, 'build.json'), JSON.stringify({
            source, mac: createHash('sha256').update('test').digest('hex')
        }))
        expect(await installedSource(launcher)).toBe(source)
        writeFileSync(exe, 'changed')
        await expect(installedSource(launcher)).rejects.toThrow('differs')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

// Run this integration test in a full checkout with the release tags.
it('compares installed and candidate trees across skipped Web releases', () => {
    for (const version of [4, 5]) {
        expect(plan('client-v1.4.3', 'client-v1.4.' + version).decision).toBe('keep')
    }
    const direct = plan('client-v1.4.5', 'client-v1.4.6')
    const cumulative = plan('client-v1.4.3', 'client-v1.4.6')
    for (const result of [direct, cumulative]) {
        expect(result.decision).toBe('stage-only')
        expect(result.client).toEqual(['cli/src/agent/agentQuotas.ts'])
    }
    expect(() => plan('not-a-real-commit-404', 'HEAD')).toThrow()
})
