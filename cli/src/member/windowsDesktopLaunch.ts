import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { lstat, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { windowsSystemTool } from '@/utils/windowsSystemTools'

// Store updates change PackageFullName and all installation digests. Bind the
// stable identity, then verify this installation through Windows before use.
const family = 'OpenAI.Codex_2p2nqsd0c76g0'
const publisher = 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'
function packageVersion(name: string): string | undefined {
    const version = /^OpenAI\.Codex_((?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){3})_x64__2p2nqsd0c76g0$/.exec(name)?.[1]
    return version && version.split('.').every(part => Number(part) <= 65535) ? version : undefined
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
    /^[a-z]:\\(?:Program Files\\)?WindowsApps$/i.test(win32.dirname(path)) && !!packageVersion(win32.basename(path))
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
// No downloaded script, execution-policy override or interpolated user data.
// VerifyContentIntegrityAsync checks the installed package against its own
// signed content. The AppX and WinRT identity/status checks are separate.
const inspect = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$stage = 'store_query'
try {
    $items = @(Get-AppxPackage -Name OpenAI.Codex -PackageTypeFilter Main)
    if ($items.Count -ne 1) { throw 'not_unique' }
    $p = $items[0]
    $stage = 'store_identity'
    if ($p.Name -cne 'OpenAI.Codex' -or $p.PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0' -or
        $p.Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or
        [string]$p.Architecture -ne 'X64' -or [string]$p.SignatureKind -ne 'Store' -or
        [string]$p.Status -ne 'Ok' -or $p.IsDevelopmentMode -isnot [bool] -or $p.IsDevelopmentMode -or $p.ResourceId) {
        throw 'identity'
    }
    $stage = 'package_layout'
    $manifest = Get-AppxPackageManifest -Package $p.PackageFullName
    $desktop = @($manifest.Package.Applications.Application | Where-Object { $_.Id -ceq 'App' -and $_.EntryPoint -eq 'Windows.FullTrustApplication' -and ($_.Executable -replace '\\','/') -eq 'app/ChatGPT.exe' })
    if ($desktop.Count -ne 1) { throw 'entry' }
    foreach ($relative in 'AppxManifest.xml','app\ChatGPT.exe','app\resources\app.asar','app\resources\codex.exe') {
        $file = Get-Item -LiteralPath (Join-Path $p.InstallLocation $relative) -Force
        if ($file.PSIsContainer -or $file.Length -le 0) { throw 'file' }
    }
    $stage = 'integrity'
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    [Windows.Management.Deployment.PackageManager,Windows.Management.Deployment,ContentType=WindowsRuntime] | Out-Null
    $manager = New-Object Windows.Management.Deployment.PackageManager
    $pkg = $manager.FindPackageForUser('', $p.PackageFullName)
    if (!$pkg -or $pkg.Id.FullName -cne $p.PackageFullName -or $pkg.Id.FamilyName -cne $p.PackageFamilyName -or
        $pkg.Id.Publisher -cne $p.Publisher -or $pkg.InstalledLocation.Path -ne $p.InstallLocation -or
        [string]$pkg.SignatureKind -ne 'Store' -or !$pkg.Status.VerifyIsOK()) { throw 'mismatch' }
    $methods = @([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
    })
    if ($methods.Count -ne 1) { throw 'async' }
    $op = $pkg.VerifyContentIntegrityAsync()
    $task = $methods[0].MakeGenericMethod([bool]).Invoke($null, @($op))
    if (!$task.Wait(90000) -or $task.Result -ne $true) { throw 'integrity' }
    $stage = 'package_changed'
    $after = @(Get-AppxPackage -Name OpenAI.Codex -PackageTypeFilter Main)
    if ($after.Count -ne 1 -or $after[0].PackageFullName -cne $p.PackageFullName -or
        $after[0].InstallLocation -ne $p.InstallLocation -or [string]$after[0].Status -ne 'Ok') { throw 'changed' }
    $running = @(Get-Process | Where-Object { $_.ProcessName -eq 'ChatGPT' }).Count
    @{name=$p.PackageFullName; family=$p.PackageFamilyName; version=[string]$p.Version;
      architecture=[string]$p.Architecture; signature=[string]$p.SignatureKind; status=[string]$p.Status;
      development=$p.IsDevelopmentMode; publisher=$p.Publisher; root=$p.InstallLocation;
      integrity=$true; running=$running} | ConvertTo-Json -Compress
} catch {
    @{failure=$stage} | ConvertTo-Json -Compress
}`

const failures = {
    store_query: '无法查询当前用户唯一的 Codex 商店安装。',
    store_identity: '需要来源和发布者可验证的 x64 Codex 商店安装。',
    package_layout: '未找到受支持的桌面入口或内置 CLI。',
    integrity: 'Windows 未确认本次安装内容完整，已保留现有程序。',
    package_changed: '检查期间商店安装已变化，请等更新结束后重新检查。'
}

export function verifiedWindowsPackage(result: string) {
    let row
    try { row = JSON.parse(result) } catch { throw new Error(failures.store_query) }
    if (typeof row?.failure === 'string' && Object.hasOwn(failures, row.failure)) {
        throw new Error(failures[row.failure as keyof typeof failures])
    }
    if (typeof row?.root !== 'string' || !packageRoot(row.root) ||
        row.name !== win32.basename(row.root) || packageVersion(row.name) !== row.version ||
        row.family !== family || row.publisher !== publisher ||
        typeof row.architecture !== 'string' || row.architecture.toLowerCase() !== 'x64' ||
        row.development !== false || row.signature !== 'Store' || row.status !== 'Ok' ||
        !Number.isSafeInteger(row.running) || row.running < 0) throw new Error(failures.store_identity)
    if (row.integrity !== true) throw new Error(failures.integrity)
    return {
        version: row.version as string,
        running: row.running as number,
        binary: win32.join(row.root, 'app', 'resources', 'codex.exe'),
        command: win32.join(row.root, 'app', 'ChatGPT.exe')
    }
}

export async function inspectWindowsPackage() {
    if (process.platform !== 'win32') throw new Error('仅支持 Windows。')
    return verifiedWindowsPackage(await query(inspect, {}, 110_000))
}

export function windowsDesktopLaunchPlan(
    result: string, executable: string, profile: string, home: string, source: NodeJS.ProcessEnv,
    nonce = randomBytes(32).toString('hex')
) {
    const { binary, command, running } = verifiedWindowsPackage(result)
    if (running !== 0) throw new Error('Windows 桌面已启动，已保留现有进程。')
    if (!local(home) || !isWindowsAdapterInvocation(executable, binary, profile, profile, nonce)) {
        throw new Error('Windows 桌面启动路径无效。')
    }
    const env = Object.fromEntries(Object.entries(source).filter(([k]) => inherited.has(k.toUpperCase())))
    return {
        command,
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
    const plan = windowsDesktopLaunchPlan(await query(inspect, {}, 110_000), executable, profile, home, process.env)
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
// Resolve the process using precisely this thread lock. Restart Manager is
// queried only. Never change a lock or ask any application to close.
const wakeQueue = String.raw`$ErrorActionPreference = 'Stop'
$thread = $env:HAPI_WAKE_THREAD
if ($thread -notmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$') { throw 'thread' }
$all = @(Get-AppxPackage -Name OpenAI.Codex -PackageTypeFilter Main)
if ($all.Count -ne 1) { throw 'package' }
$p = $all[0]
$cmd = Join-Path $p.InstallLocation 'app\ChatGPT.exe'
$cli = Join-Path $p.InstallLocation 'app\resources\codex.exe'
if ($p.PackageFamilyName -cne 'OpenAI.Codex_2p2nqsd0c76g0' -or
    $p.Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B' -or
    $p.IsDevelopmentMode -ne $false -or [string]$p.SignatureKind -ne 'Store' -or
    [string]$p.Status -ne 'Ok' -or [string]$p.Architecture -ne 'X64' -or
    $cmd -ne $env:HAPI_WAKE_COMMAND -or $cli -ne $env:HAPI_WAKE_CLI) { throw 'package' }
$manifest = Get-AppxPackageManifest -Package $p.PackageFullName
$app = @($manifest.Package.Applications.Application | Where-Object {
    $_.Id -ceq 'App' -and ($_.Executable -replace '\\','/') -eq 'app/ChatGPT.exe'
})
if ($app.Count -ne 1) { throw 'app' }
$route = @($app[0].Extensions.Extension | Where-Object {
    $_.Category -eq 'windows.protocol' -and $_.Protocol.Name -ceq 'codex' -and
    $_.Protocol.Parameters -ceq '--single-argument %1'
})
if ($route.Count -ne 1) { throw 'protocol' }
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class HapiQueueOwner {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Info {
        public uint pid;
        public System.Runtime.InteropServices.ComTypes.FILETIME start;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=256)] public string app;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=64)] public string service;
        public uint type, status, session;
        public int restartable;
    }
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmStartSession(out uint handle, uint flags, StringBuilder key);
    [DllImport("rstrtmgr.dll", CharSet=CharSet.Unicode)]
    static extern int RmRegisterResources(uint handle, uint count, string[] files,
        uint apps, IntPtr processes, uint services, IntPtr names);
    [DllImport("rstrtmgr.dll")]
    static extern int RmGetList(uint handle, out uint needed, ref uint count, [Out] Info[] rows, out uint reason);
    [DllImport("rstrtmgr.dll")]
    static extern int RmEndSession(uint handle);
    public static int Find(string path) {
        uint handle, needed, count = 1, reason;
        if (RmStartSession(out handle, 0, new StringBuilder(33)) != 0) return 0;
        try {
            if (RmRegisterResources(handle, 1, new[]{path}, 0, IntPtr.Zero, 0, IntPtr.Zero) != 0) return 0;
            var rows = new Info[1];
            if (RmGetList(handle, out needed, ref count, rows, out reason) != 0 || count != 1) return 0;
            var row = rows[0];
            long stamp = ((long)row.start.dwHighDateTime << 32) | (uint)row.start.dwLowDateTime;
            using (var proc = System.Diagnostics.Process.GetProcessById((int)row.pid))
                return proc.StartTime.ToFileTimeUtc() == stamp ? proc.Id : 0;
        } finally { RmEndSession(handle); }
    }
}
'@
$writer = [HapiQueueOwner]::Find($env:HAPI_WAKE_LOCK)
if ($writer -le 0) { throw 'owner' }
$desktop = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$current = $writer
$childTime = [DateTime]::MaxValue
$found = $false
for ($i = 0; $i -lt 8 -and $current -gt 0; $i++) {
    $row = Get-CimInstance -ClassName Win32_Process -Filter ("ProcessId = " + $current)
    if (!$row -or $row.SessionId -ne $desktop -or !$row.CreationDate -or $row.CreationDate -gt $childTime -or
        (Invoke-CimMethod -InputObject $row -MethodName GetOwnerSid).Sid -ne $sid) { throw 'owner' }
    if ($i -eq 0 -and $row.ExecutablePath -ne $cli) { throw 'cli' }
    if ($row.ExecutablePath -eq $cmd) { $found = $true; break }
    if (!$row.ExecutablePath.StartsWith(($p.InstallLocation + '\'), [StringComparison]::OrdinalIgnoreCase)) { throw 'parent' }
    $current = $row.ParentProcessId
    $childTime = $row.CreationDate
}
if (!$found -or [HapiQueueOwner]::Find($env:HAPI_WAKE_LOCK) -ne $writer) { throw 'changed' }
# Address the verified Store app directly, never a system-wide default URL handler.
$start = New-Object Diagnostics.ProcessStartInfo
$start.FileName = $cmd
$start.WorkingDirectory = Split-Path -Parent $cmd
$start.UseShellExecute = $false
$start.Arguments = '--single-argument codex://threads/wake/' + $thread
$signal = [Diagnostics.Process]::Start($start)
$signal.Dispose()
'woken'`

/** Only a verified, already running desktop may be signalled. */
export async function wakeWindowsQueue(binary: string, lock: string, thread: string) {
    const root = win32.resolve(binary, '..', '..', '..')
    if (process.platform !== 'win32' || !packageRoot(root) || !local(binary) || !local(lock) ||
        !equal(binary, win32.join(root, 'app', 'resources', 'codex.exe')) ||
        !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(thread) ||
        win32.basename(lock) !== thread + '.lock' || win32.basename(win32.dirname(lock)) !== 'thread-writer-locks') {
        throw new Error('Invalid Windows queue source')
    }
    const response = await query(wakeQueue, {
        HAPI_WAKE_COMMAND: win32.join(root, 'app', 'ChatGPT.exe'), HAPI_WAKE_CLI: binary,
        HAPI_WAKE_LOCK: lock, HAPI_WAKE_THREAD: thread
    }, 8_000)
    if (response.trim() !== 'woken') throw new Error('Could not notify the desktop queue')
}
