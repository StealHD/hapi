import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pinMacExecutable } from './macExecutable'

describe('macOS compiled executable identity', () => {
    it('does not override development commands or other platforms', () => {
        expect(pinMacExecutable('linux', '/$bunfs/root/cli', 'missing')).toBeUndefined()
        expect(pinMacExecutable('darwin', 'src/index.ts', 'missing')).toBeUndefined()
    })

    it.skipIf(process.platform === 'win32')('keeps a real version path when the current symlink changes', () => {
        const dir = mkdtempSync(join(tmpdir(), 'hapi-pin-'))
        try {
            const link = join(dir, 'current')
            for (const name of ['v1', 'v2']) writeFileSync(join(dir, name), name)
            symlinkSync('v1', link)
            const before = pinMacExecutable('darwin', '/$bunfs/root/hapi', link)!
            unlinkSync(link)
            symlinkSync('v2', link)
            expect(readFileSync(before, 'utf8')).toBe('v1')
            expect(pinMacExecutable('darwin', '/$bunfs/root/hapi', link)).toBe(realpathSync(join(dir, 'v2')))
        } finally {
            rmSync(dir, { force: true, recursive: true })
        }
    })
})
