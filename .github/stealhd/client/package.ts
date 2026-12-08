// Run from the repository root in a clean checkout. Build only the member entrypoint.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { clientTag, clientTargets } from '../../../cli/src/member/release'

const tag = clientTag.parse(process.argv[2])
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const out = resolve(process.argv[3] || 'cli/dist-exe/client', tag)
mkdirSync(out, { recursive: true })
const temp = mkdtempSync(join(out, '.build-'))

async function sums(dir: string, names: string[]) {
    const lines: string[] = []
    for (const name of names) {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(join(dir, name))) hash.update(chunk)
        lines.push(`${hash.digest('hex')}  ${name}\n`)
    }
    writeFileSync(join(dir, 'SHA256SUMS'), lines.join(''))
}

try {
    for (const { target, asset } of Object.values(clientTargets)) {
        execFileSync(process.execPath, [
            'run', 'scripts/build-executable.ts', '--target', target, '--outdir', temp,
            '--client-tag', tag, '--client-sha', sha
        ], { cwd: 'cli', stdio: 'inherit' })
        const dir = join(temp, target)
        const binary = target === 'bun-windows-x64' ? 'hapi.exe' : 'hapi'
        const files = [binary, 'README.txt', 'PROMPT.txt', 'LICENSE', 'NOTICE.txt', 'VERSION']
        copyFileSync('LICENSE', join(dir, 'LICENSE'))
        copyFileSync('cli/NOTICE', join(dir, 'NOTICE.txt'))
        for (const name of ['README.txt', 'PROMPT.txt']) {
            copyFileSync(join(import.meta.dir, name), join(dir, name))
        }
        writeFileSync(join(dir, 'VERSION'), `${tag}\n${sha}\nhttps://github.com/StealHD/hapi/tree/${sha}\n`)
        await sums(dir, files)
        // Start a new archive each time. zip normally preserves unlisted entries on rebuild.
        const archive = join(temp, asset)
        execFileSync('zip', ['-q', '-X', archive, ...files, 'SHA256SUMS'], { cwd: dir })
        execFileSync('unzip', ['-tq', archive], { stdio: 'inherit' })
        copyFileSync(archive, join(out, asset))
    }
    await sums(out, Object.values(clientTargets).map(({ asset }) => asset))
    console.log(`Member packages: ${out}`)
} finally {
    rmSync(temp, { recursive: true, force: true })
}
