import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { z } from 'zod'
import { projectPathKey } from '@hapi/protocol'

const preference = z.object({ account: z.string(), directory: z.string(), windowsDesktop: z.boolean().optional() })
const file = () => join(process.env.HAPI_HOME!, 'project-sync.json')
const identity = (token: string) => createHash('sha256').update(JSON.stringify([process.env.HAPI_API_URL, token])).digest('hex')
export const projectHomeKey = (dir: string) => createHash('sha256').update(dir).digest('hex')
export const memberClient = () => Boolean(process.env.HAPI_SENMORA_CLIENT_TAG && process.env.HAPI_HOME)
export const usesWindowsProjectWorkspace = () => process.platform === 'win32' && memberClient()

export function selectedProjectHome(token: string | undefined, requireDesktop = false): string | null {
    if (!memberClient() || !token) return null
    try {
        const config = preference.parse(JSON.parse(readFileSync(file(), 'utf8')))
        if (requireDesktop && config.windowsDesktop !== true) return null
        return config.account === identity(token) && isAbsolute(config.directory) ? config.directory : null
    } catch { return null }
}

export function projectHomeCandidates(user = homedir(), env = process.env): string[] {
    const dirs: string[] = []
    if (env.CODEX_HOME) dirs.push(env.CODEX_HOME)
    try {
        const settings = JSON.parse(readFileSync(join(user, '.cc-switch', 'settings.json'), 'utf8'))
        if (typeof settings.codexConfigDir === 'string' && settings.codexConfigDir.trim()) dirs.push(settings.codexConfigDir.trim())
    } catch { /* CC Switch is optional. */ }
    const fallback = join(user, '.codex')
    if (!dirs.length || existsSync(fallback)) dirs.push(fallback)
    const candidates = new Map<string, string>()
    for (const value of dirs) {
        const dir = value.startsWith('~/') ? join(user, value.slice(2)) : value
        const key = projectPathKey(dir)
        if (!candidates.has(key)) candidates.set(key, dir)
    }
    return [...candidates.values()]
}

export async function configureProjects(args: string[], profileDir: string) {
    const desktop = args[0] === 'enable' && args[1] === '--desktop'
    const parsed = desktop ? ['enable', ...args.slice(2)] : args
    const [action = 'status', option, override] = parsed
    if ((desktop && !usesWindowsProjectWorkspace()) || !['status', 'enable', 'disable'].includes(action) || parsed.length > 3
        || (option !== undefined && (action !== 'enable' || option !== '--home' || !override))) {
        throw new Error('Usage: projects status | enable [--home <Codex directory>] | disable')
    }
    let token = ''
    try { token = JSON.parse(readFileSync(join(profileDir, 'settings.json'), 'utf8')).cliApiToken || '' } catch { /* Not logged in */ }
    const current = selectedProjectHome(token)
    if (action === 'status') {
        console.log(current ? `Project sync enabled: ${current}` : 'Project sync is off. Run projects enable to choose this device’s Codex projects.')
        if (current && usesWindowsProjectWorkspace()) {
            console.log(selectedProjectHome(token, true) ? 'Windows desktop control authorized.' : 'Existing Codex conversations are read-only.')
        }
        return
    }
    if (action === 'disable') {
        if (existsSync(file())) {
            const { unlinkSync } = await import('node:fs')
            unlinkSync(file())
        }
        console.log('Project sync disabled.')
        return
    }
    if (!token) throw new Error('Sign in to this Hub with auth login before enabling project sync.')
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run projects enable in your own interactive terminal.')
    const dirs = override ? [override] : desktop && current ? [current] : projectHomeCandidates()
    const input = createInterface({ input: process.stdin, output: process.stdout })
    try {
        let dir = dirs[0]
        if (dirs.length > 1) {
            dirs.forEach((value, index) => console.log(`${index + 1}. ${value}`))
            const choice = Number(await input.question('Choose the directory used by your Codex (number): '))
            if (!Number.isInteger(choice) || !dirs[choice - 1]) throw new Error('Choose a listed directory, or pass --home.')
            dir = dirs[choice - 1]
        }
        if (process.platform === 'win32' && (/^\\\\(?:wsl\$|wsl\.localhost)\\/i.test(dir) || /^\/(?:home|mnt)\//.test(dir))) {
            throw new Error('This directory belongs to WSL. Use the Linux client inside that distribution with its Linux Codex directory.')
        }
        if (!isAbsolute(dir)) throw new Error('Choose an absolute Codex data directory.')
        if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error('Codex data directory not found. Open Codex or use projects enable --home with its data directory.')
        dir = realpathSync(resolve(dir))
        const workspaceNotice = usesWindowsProjectWorkspace()
            ? '此 HAPI 账号也可浏览正式项目的根目录及子目录，并在其中启动会话。项目增删会自动更新目录权限。'
            : '文件操作限于 Runner 已开放的目录。'
        console.log(`Hub: ${process.env.HAPI_API_URL}\nCodex: ${dir}\n将同步本机全部正式项目与会话标题。此 HAPI 账号可按需读取聊天正文。${workspaceNotice}`)
        if (desktop) {
            console.log('允许此账号在已同步的 Windows 原会话中发送消息、答题及调整会话设置。消息可能执行任务并使用模型额度。')
        } else if (usesWindowsProjectWorkspace() && selectedProjectHome(token, true)) {
            console.log('继续将关闭 Windows 原会话控制，保留项目同步。')
        }
        const answer = (await input.question('Enable project sync on this device? [y/N] ')).trim().toLowerCase()
        if (!['y', 'yes'].includes(answer)) { console.log('Cancelled.'); return }
        mkdirSync(profileDir, { recursive: true, mode: 0o700 })
        const temp = file() + '.' + randomUUID()
        writeFileSync(temp, JSON.stringify({ account: identity(token), directory: dir, ...(desktop ? { windowsDesktop: true } : {}) }), { mode: 0o600, flag: 'wx' })
        renameSync(temp, file())
        console.log('Project sync enabled. The online Runner will pick up this choice on its next heartbeat.')
    } finally { input.close() }
}
