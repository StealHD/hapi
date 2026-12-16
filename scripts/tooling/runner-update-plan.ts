/**
 * Read-only release planning. An installed commit can lag several Web releases.
 * Never change a launcher, launch agent or process from the planning path.
 */
import { createHash } from 'node:crypto'
import { createReadStream, readFileSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dir, '../..')

export async function installedSource(launcher = join(homedir(), '.local/bin/hapi')) {
    const exe = realpathSync(launcher)
    const dir = dirname(exe)
    const source = readFileSync(join(dir, 'commit'), 'utf8').trim()
    const meta = JSON.parse(readFileSync(join(dir, 'build.json'), 'utf8'))
    if (!/^[a-f0-9]{40}$/.test(source) || meta.source !== source) throw new Error('Unknown installed source')
    const sha = createHash('sha256')
    for await (const chunk of createReadStream(exe)) sha.update(chunk)
    if (sha.digest('hex') !== meta.mac || realpathSync(launcher) !== exe) {
        throw new Error('Installed Runner changed or differs from its build manifest')
    }
    return source
}

function git(...args: string[]) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 })
}

export function classify(paths: string[]) {
    const client = new Set<string>()
    const review = new Set<string>()
    let hub = false
    let web = false
    for (const path of paths) {
        if (/^(archive\/worklog\/|docs\/|e2e\/|ios\/|android\/|website\/|\.github\/workflows\/)/.test(path)
            || /\.(md|mdx)$|\.(spec|test)\.[tj]sx?$/.test(path)) continue
        if (/^web\//.test(path)) web = true
        else if (/^hub\//.test(path)) hub = true
        else if (/^(cli\/|shared\/|bun\.lockb?$|bunfig\.toml$|package\.json$|tsconfig[^/]*\.json$|\.github\/stealhd\/client\/)/.test(path)) {
            client.add(path)
        } else review.add(path)
    }
    return {
        web, hub, checkOldRunnerCompatibility: hub || client.size > 0,
        decision: client.size ? 'stage-only' : review.size ? 'review' : 'keep',
        client: [...client].sort(), review: [...review].sort()
    }
}

export function plan(installed: string, target: string) {
    const resolveCommit = (ref: string) => git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim()
    const from = resolveCommit(installed)
    const to = resolveCommit(target === '--worktree' ? 'HEAD' : target)
    const files = (...args: string[]) => git(...args).split('\0').filter(Boolean)
    const changed = files('diff', '--name-only', '--no-renames', '-z', from, ...(target === '--worktree' ? [] : [to]), '--')
    if (target === '--worktree') changed.push(...files('ls-files', '-z', '--others', '--exclude-standard'))
    return { installed: from, target: to, includeLocalChanges: target === '--worktree', ...classify(changed) }
}

if (import.meta.main) {
    const [target, from, ...extra] = process.argv.slice(2)
    if (!target || extra.length || (target.startsWith('-') && target !== '--worktree')) {
        throw new Error('Usage: bun scripts/tooling/runner-update-plan.ts <target-ref|--worktree> [installed-ref]')
    }
    console.log(JSON.stringify(plan(from ?? await installedSource(), target), null, 2))
}
