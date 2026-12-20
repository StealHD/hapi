import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const repo = 'StealHD/hapi'
const number = '(0|[1-9][0-9]{0,8})'
const tagPattern = new RegExp(`^client-v${number}\\.${number}\\.${number}$`)
export const clientTag = z.string().regex(tagPattern, 'Expected client-vX.Y.Z')
export const clientTargets = {
    'darwin-arm64': { target: 'bun-darwin-arm64', asset: 'HAPI-Mac-Apple-Silicon.zip' },
    'linux-x64': { target: 'bun-linux-x64-baseline', asset: 'HAPI-Linux-x86_64.zip' },
    'win32-x64': { target: 'bun-windows-x64', asset: 'HAPI-Windows-x64.zip' }
} as const

export function clientTarget(key = `${process.platform}-${process.arch}`) {
    if (!Object.hasOwn(clientTargets, key)) throw new Error(`Unsupported client platform ${key}`)
    return clientTargets[key as keyof typeof clientTargets]
}

export function newer(candidate: string, installed: string): boolean {
    const parts = (tag: string) => clientTag.parse(tag).slice('client-v'.length).split('.').map(Number)
    const a = parts(candidate)
    const b = parts(installed)
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return a[i] > b[i]
    }
    return false
}

const releaseSchema = z.object({
    tag_name: clientTag,
    draft: z.literal(false),
    prerelease: z.literal(false),
    assets: z.array(z.object({ name: z.string() }).passthrough())
})
const assetSchema = z.object({
    name: z.string(),
    state: z.literal('uploaded'),
    size: z.number().int().positive().max(300 * 1024 * 1024),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/)
})

// Windows-only maintenance releases must never become the shared latest release.
// The executable in the verified ZIP pins its version. Users cannot supply a URL.
async function readRelease(tag?: string) {
    const windows = tag ? 'windows-' + clientTag.parse(tag) : undefined
    const path = windows ? 'tags/' + windows : 'latest'
    const response = await fetch(`https://api.github.com/repos/${repo}/releases/${path}`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'hapi-senmora' },
        signal: AbortSignal.timeout(15_000),
        redirect: 'error'
    })
    if (!response.ok) throw new Error(`GitHub release lookup failed (HTTP ${response.status})`)
    const schema = windows ? releaseSchema.extend({ tag_name: z.literal(windows) }) : releaseSchema
    const release = schema.parse(await response.json())
    const target = windows ? clientTargets['win32-x64'] : clientTarget()
    const assets = release.assets.filter(a => a.name === target.asset)
    if (assets.length !== 1) throw new Error('Missing or ambiguous client archive')
    return { tag: tag ?? release.tag_name, asset: assetSchema.parse(assets[0]) }
}

export function latestClient() {
    return readRelease()
}

export function windowsPackageRelease(tag: string) {
    return readRelease(clientTag.parse(tag))
}

// Only fetch the expected named asset from this repository. The release API supplies
// an independent SHA-256 digest. No Hub auth headers or credentials go to GitHub.
export async function downloadClient(release: Awaited<ReturnType<typeof latestClient>>, zip: string) {
    const { tag, asset } = release
    const response = await fetch(`https://github.com/${repo}/releases/download/${tag}/${asset.name}`, {
        signal: AbortSignal.timeout(300_000)
    })
    if (!response.ok || !response.body || !response.url.startsWith('https://')) {
        throw new Error(`Client download failed (HTTP ${response.status})`)
    }
    const file = await open(zip, 'wx', 0o600)
    const hash = createHash('sha256')
    let bytes = 0
    try {
        for await (const chunk of response.body) {
            bytes += chunk.byteLength
            if (bytes > asset.size) throw new Error('Oversized client archive')
            hash.update(chunk)
            await file.writeFile(chunk)
        }
    } finally {
        await file.close()
    }
    if (bytes !== asset.size || `sha256:${hash.digest('hex')}` !== asset.digest) {
        throw new Error('Client archive size or SHA-256 mismatch')
    }
}

// Never extract archive-supplied paths. Send one exact entry to a newly created file.
export function extractClient(zip: string, destination: string) {
    const windows = process.platform === 'win32'
    const tool = windows ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : '/usr/bin/unzip'
    const args = windows ? ['-xOf', zip, 'hapi.exe'] : ['-p', zip, 'hapi']
    const fd = openSync(destination, 'wx', 0o700)
    try {
        const result = spawnSync(tool, args, { stdio: ['ignore', fd, 'pipe'], timeout: 120_000, windowsHide: true })
        if (result.error || result.status !== 0) throw new Error(`Cannot unpack client with ${tool}`)
    } finally {
        closeSync(fd)
    }
}

export function verifyClient(binary: string, tag: string) {
    const result = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
    const [name, version, commit] = (result.stdout ?? '').trim().split(' ')
    if (result.status !== 0 || name !== 'hapi-senmora' || version !== tag || !/^[0-9a-f]{40}$/.test(commit)) {
        throw new Error('Client binary failed platform/version check')
    }
}
