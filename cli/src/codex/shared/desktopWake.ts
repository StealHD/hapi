import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { posix } from 'node:path'
import { z } from 'zod'

// Only builds whose wakeQueuedThread route and process ancestry were checked.
// Match the pair, never mix an older version with a newer build number.
const wakeBuilds = new Set(['26.1209.41427:40556', '26.1212.21740:41015'])
const app = '/Applications/ChatGPT.app'
const plist = `${app}/Contents/Info.plist`
const chat = `${app}/Contents/MacOS/ChatGPT`
const codex = `${app}/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex`
const helper = `${app}/Contents/Frameworks/Codex Framework.framework/Versions/159.0.8154.59/Helpers/Codex (Aperitif).app/Contents/MacOS/Codex (Aperitif)`

function run(file: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
        execFile(file, args, { timeout: 2_000, maxBuffer: 16_384 }, (error, stdout) => {
            if (error) reject(error)
            else resolve(stdout.trim())
        })
    })
}

async function processInfo(pid: string, uid: number) {
    const row = await run('/bin/ps', ['-ww', '-p', pid, '-o', 'uid=,ppid=,comm='])
    const match = /^(\d+)\s+(\d+)\s+(.+)$/.exec(row)
    if (!match || Number(match[1]) !== uid) return
    return { parent: match[2], command: posix.normalize(match[3]) }
}

/** Only the verified desktop build can receive this private URL. Never take the writer lock. */
export function createDesktopWake(threadId: string, home: string) {
    async function check(): Promise<boolean> {
        try {
            if (process.platform !== 'darwin' || !z.uuid().safeParse(threadId).success) return false
            const { uid, homedir } = userInfo()
            if (home !== posix.join(homedir, '.codex')) return false
            const lock = posix.join(home, 'thread-writer-locks', `${threadId}.lock`)
            if (await realpath(app) !== app || await realpath(lock) !== lock) return false
            const info = await stat(lock)
            if (!info.isFile() || info.uid !== uid || info.nlink !== 1) return false

            const [version, build] = await Promise.all([
                run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist]),
                run('/usr/bin/plutil', ['-extract', 'CFBundleVersion', 'raw', plist])
            ])
            if (!wakeBuilds.has(`${version}:${build}`)) return false

            // macOS may report a blank lock flag. Require exactly one opener and
            // trace it back to ChatGPT, since HAPI can use the same bundled CLI.
            const pid = await run('/usr/sbin/lsof', ['-nP', '-t', '--', lock])
            if (!/^[1-9]\d*$/.test(pid)) return false
            const writer = await processInfo(pid, uid)
            if (writer?.command !== codex) return false
            let parent = await processInfo(writer.parent, uid)
            if (parent?.command === helper) parent = await processInfo(parent.parent, uid)
            return parent?.command === chat
        } catch {
            return false
        }
    }

    async function wake(): Promise<void> {
        if (!await check()) throw new Error('Desktop wake unavailable for this thread')
        await run('/usr/bin/open', ['-g', '-a', app, `codex://threads/wake/${threadId}`])
    }

    return { check, wake }
}
