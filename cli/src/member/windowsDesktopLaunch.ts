import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { windowsSystemTool } from '@/utils/windowsSystemTools'

// SHA-256 FileHash entries from the official Windows x64 MSIX, build 43690.
// The CLI in the npm package has a different signature, even for the same version.
const fullName = 'OpenAI.Codex_26.1215.2850.0_x64__2p2nqsd0c76g0'
const publisher = 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'
const pins = {
    'AppxManifest.xml': '5a84cd009f26bfca7a19d11412ec169eb6dd74d16db6f5aa90ad22d228d6fb7f',
    'app\\ChatGPT.exe': 'b21d85ce8491691393e66eaf99e82cce40ef4c7c91920af28ff720f9c2f9f8a3',
    'app\\resources\\app.asar': '636b51878dab139640cfa0ec43fec228f7db9db53ced572a3db8e188374afee0',
    'app\\resources\\codex.exe': '3f3cf63676a1904bdaeebd3cfa55e6d112f81b3612f4eb1244ac6995a488a9bd'
}
const inherited = new Set([
    'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PATH', 'TEMP', 'TMP',
    'USERPROFILE', 'USERNAME', 'USERDOMAIN', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA',
    'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PUBLIC', 'ALLUSERSPROFILE',
    'COMMONPROGRAMFILES', 'COMMONPROGRAMFILES(X86)', 'COMMONPROGRAMW6432', 'PROCESSOR_ARCHITECTURE',
    'NUMBER_OF_PROCESSORS', 'OS', 'SESSIONNAME', 'LANG', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY'
])
const local = (path: string) => typeof path === 'string' && /^[a-z]:[\\/][^\\/]/i.test(path) && !/[\x00-\x1f"<>:*?|]/.test(path.slice(2))
    && path.slice(3).split(/[\\/]/).every(part => part !== '' && !/[. ]$/.test(part))
const equal = (a: string, b: string) => win32.normalize(a).toLowerCase() === win32.normalize(b).toLowerCase()

const packageRoot = (path: string) => local(path) &&
    /^[a-z]:\\(?:Program Files\\)?WindowsApps$/i.test(win32.dirname(path)) && win32.basename(path) === fullName
const validNonce = (nonce: string) => typeof nonce === 'string' && /^[0-9a-f]{64}$/.test(nonce)
const validPid = (pid: unknown): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0 && pid <= 0xffffffff

/** Check these values before dispatching an adapter command or setting HAPI_HOME. */
export function isWindowsAdapterInvocation(exe: string, binary: string, profile: string, actualProfile: string, nonce: string) {
    if (!validNonce(nonce) || ![exe, binary, profile].every(local) || profile !== actualProfile
        || !/\.exe$/i.test(exe) || equal(exe, binary)) return false
    const root = win32.resolve(binary, '..', '..', '..')
    return packageRoot(root) && equal(binary, win32.join(root, 'app', 'resources', 'codex.exe'))
}

// Never interpolate the caller's home, profile, CLI path or any account settings into PowerShell.
const inspect = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$items = @(Get-AppxPackage -Name OpenAI.Codex)',
    'if ($items.Count -ne 1) { throw "No unique package" }',
    '$p = $items[0]',
    'if ($p.IsDevelopmentMode -or $p.Status -ne "Ok" -or $p.SignatureKind -ne "Store") { throw "Invalid package" }',
    '$hashes = @{}',
    ...Object.keys(pins).map(file =>
        "$hashes['" + file + "'] = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $p.InstallLocation '" + file + "')).Hash"),
    // Check last, after the expensive file hashing. Never close an existing desktop.
    '$running = @(Get-Process | Where-Object { $_.ProcessName -eq "ChatGPT" }).Count',
    '@{ name=$p.PackageFullName; publisher=$p.Publisher; root=$p.InstallLocation; hashes=$hashes; running=$running } | ConvertTo-Json -Compress'
].join('\n')

export function windowsDesktopLaunchPlan(
    result: string, executable: string, profile: string, home: string, source: NodeJS.ProcessEnv,
    nonce = randomBytes(32).toString('hex')
) {
    const row = JSON.parse(result)
    if (row?.running !== 0) throw new Error('Windows 桌面已启动或无法确认状态，已保留现有进程。')
    if (row.name !== fullName || row.publisher !== publisher || typeof row.root !== 'string'
        || !packageRoot(row.root)
        || !Object.entries(pins).every(([key, hash]) => row.hashes?.[key]?.toLowerCase() === hash)) {
        throw new Error('无法核实受支持的 Windows 桌面版本和文件，已取消启动。')
    }
    const binary = win32.join(row.root, 'app', 'resources', 'codex.exe')
    if (!local(home) || !isWindowsAdapterInvocation(executable, binary, profile, profile, nonce)) {
        throw new Error('Windows 桌面启动路径无效。')
    }
    const env = Object.fromEntries(Object.entries(source).filter(([k]) => inherited.has(k.toUpperCase())))
    return {
        command: win32.join(row.root, 'app', 'ChatGPT.exe'),
        env: {
            ...env,
            CODEX_CLI_PATH: executable,
            HAPI_WIN_ANSWER_BINARY: binary,
            HAPI_WIN_ANSWER_LAUNCH: nonce,
            HAPI_WIN_ANSWER_PROFILE: profile,
            CODEX_HOME: home,
            HAPI_WINDOWS_DESKTOP: '1'
        }
    }
}

// Read only the requested PID and its ancestors. No command lines or process environments.
const lineage = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    '$session = [Diagnostics.Process]::GetCurrentProcess().SessionId',
    '$current = [uint32]$env:HAPI_VERIFY_PID',
    '$chain = @()',
    'for ($i = 0; $i -lt 10 -and $current -gt 0; $i++) {',
    '  $row = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = " + $current) -Property ProcessId,ParentProcessId,SessionId,CreationDate,ExecutablePath',
    '  if (!$row -or $row.SessionId -ne $session -or !$row.CreationDate) { throw "Unknown process" }',
    '  $chain += @{ id=$row.ProcessId; parent=$row.ParentProcessId; image=$row.ExecutablePath; start=([DateTimeOffset]$row.CreationDate).ToUnixTimeMilliseconds() }',
    '  if ($current -eq [uint32]$env:HAPI_VERIFY_DESKTOP) { break }',
    '  $current = $row.ParentProcessId',
    '}',
    'ConvertTo-Json -InputObject $chain -Compress'
].join('\n')

export function windowsOwnerMatches(result: string, adapter: number, desktop: number, executable: string, command: string) {
    const rows = JSON.parse(result)
    const root = win32.dirname(win32.dirname(command))
    if (!Array.isArray(rows) || rows.length < 2 || rows.length > 10 || !packageRoot(root)
        || !equal(command, win32.join(root, 'app', 'ChatGPT.exe'))
        || rows[0]?.id !== adapter || rows.at(-1)?.id !== desktop) return false
    const seen = new Set<number>()
    for (const [i, row] of rows.entries()) {
        if (!validPid(row?.id) || seen.has(row.id) || !local(row.image)
            || !Number.isSafeInteger(row.start) || row.start <= 0) return false
        seen.add(row.id)
        if (i && (rows[i - 1].parent !== row.id || rows[i - 1].start < row.start)) return false
        if (i === 0) {
            if (!equal(row.image, executable)) return false
        } else if (row.id === desktop) {
            if (!equal(row.image, command)) return false
        } else if (!row.image.toLowerCase().startsWith(root.toLowerCase() + '\\')) return false
    }
    return true
}

async function readMarker(file: string) {
    try {
        const info = await lstat(file)
        if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 16384) {
            throw new Error('Windows 桌面握手文件无效。')
        }
        if (info.size) return await readFile(file, 'utf8')
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    return undefined
}

/** Only a verified adapter with a live owner may report a successful connection. */
export async function confirmWindowsLaunch(
    profile: string, nonce: string, binary: string, home: string,
    alive: () => boolean, verify: (pid: number, timeout: number) => Promise<boolean>, timeout = 45_000
) {
    if (!validNonce(nonce)) throw new Error('Windows 桌面握手标识无效。')
    const ready = join(profile, 'windows-owner-ready-' + nonce + '.json')
    const allow = join(profile, 'windows-owner-allow-' + nonce + '.txt')
    const up = join(profile, 'windows-owner-up-' + nonce + '.txt')
    const deadline = Date.now() + timeout
    const check = () => {
        if (!alive() || Date.now() >= deadline) throw new Error('未确认 Windows 桌面答题连接，已保留现有程序。')
    }
    let authorized = false
    try {
        let owner: number | undefined
        while (true) {
            check()
            if (!owner) {
                const value = await readMarker(ready)
                if (value?.trimEnd().endsWith('}')) {
                    const row = JSON.parse(value)
                    if (!validPid(row.pid) || !local(row.binary) || !equal(row.binary, binary)
                        || !local(row.home) || !equal(row.home, home)
                        || !await verify(row.pid, Math.max(1, deadline - Date.now()))) {
                        throw new Error('Windows 桌面进程或资料目录不匹配，未授权。')
                    }
                    if (await readMarker(up)) throw new Error('Windows 桌面握手顺序异常。')
                    check()
                    owner = row.pid
                    await writeFile(allow, String(owner), { flag: 'wx', mode: 0o600 })
                    authorized = true
                }
            } else {
                const result = await readMarker(up)
                if (result) {
                    check()
                    if (result !== String(owner)) throw new Error('Windows 桌面答题进程未匹配。')
                    return
                }
            }
            await delay(Math.min(150, Math.max(1, deadline - Date.now())))
        }
    } finally {
        const files = authorized ? [allow, ready, up] : [ready, up]
        await Promise.all(files.map(file => unlink(file).catch(error => {
            if (error.code !== 'ENOENT') throw error
        })))
    }
}

/**
 * The desktop may restart its stdio child without restarting the window.
 * Stay attached to this one desktop's lifetime. A previous handshake never
 * authorizes a replacement PID, even though it inherits the same launch nonce.
 */
export async function followWindowsLaunch(
    profile: string, nonce: string, binary: string, home: string,
    alive: () => boolean, verify: (pid: number, timeout: number) => Promise<boolean>,
    connected: () => void, pollMs = 1000
) {
    const confirm = async () => {
        await confirmWindowsLaunch(profile, nonce, binary, home, alive, verify)
        connected()
    }
    await confirm()
    const ready = join(profile, 'windows-owner-ready-' + nonce + '.json')
    while (alive()) {
        await delay(pollMs)
        if (!alive()) break
        if (await readMarker(ready)) await confirm()
    }
}

async function query(script: string, extra: NodeJS.ProcessEnv = {}, timeout = 30_000) {
    const ps = windowsSystemTool('powershell')
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => inherited.has(k.toUpperCase())))
    const { stdout } = await promisify(execFile)(ps, ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', script], {
        env: { ...env, ...extra, PSModulePath: win32.join(win32.dirname(ps), 'Modules') },
        cwd: win32.dirname(ps), encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16384
    }).catch(() => { throw new Error('Windows 桌面包或进程验证失败，未更改现有程序。') })
    return stdout
}

export async function launchWindowsDesktop(profile: string, home: string): Promise<void> {
    if (process.platform !== 'win32' || !(await import('@/projectPath')).isBunCompiled()) {
        throw new Error('请在 Windows 上使用独立版启动。')
    }
    const executable = process.execPath
    for (const [path, file] of [[profile, false], [home, false], [executable, true]] as const) {
        if (!local(path) || !equal(await realpath(path), path)
            || !(file ? (await stat(path)).isFile() : (await stat(path)).isDirectory())) {
            throw new Error('请使用已确认的本地目录和独立程序。')
        }
    }
    const plan = windowsDesktopLaunchPlan(await query(inspect), executable, profile, home, process.env)
    const child = spawn(plan.command, [], {
        cwd: win32.dirname(plan.command), env: plan.env, detached: true, stdio: 'ignore'
    })
    await new Promise<void>((resolve, reject) => {
        child.once('error', () => reject(new Error('Windows 桌面启动失败。')))
        child.once('spawn', () => { child.unref(); resolve() })
    })
    const desktop = child.pid
    if (!validPid(desktop)) throw new Error('无法确认 Windows 桌面进程。')
    const alive = () => child.exitCode === null && child.signalCode === null
    await followWindowsLaunch(profile, plan.env.HAPI_WIN_ANSWER_LAUNCH, plan.env.HAPI_WIN_ANSWER_BINARY, home,
        alive, async (pid, remaining) => {
            const result = await query(lineage, {
                HAPI_VERIFY_PID: String(pid), HAPI_VERIFY_DESKTOP: String(desktop)
            }, Math.min(remaining, 12_000))
            return windowsOwnerMatches(result, pid, desktop, executable, plan.command)
        }, () => console.log('Windows 桌面答题已连接。请保留此窗口，桌面退出后自动结束。'))
}
