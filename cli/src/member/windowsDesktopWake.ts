import { lstat, realpath } from 'node:fs/promises'
import { win32 } from 'node:path'
import { z } from 'zod'
import { wakeWindowsQueue } from './windowsDesktopLaunch'

/** Use the native queue and the same thread-only URL as the Mac client.
 * The original desktop stays in control. No answer content is placed in a URI.
 */
export function createWindowsDesktopWake(threadId: string, source: { home: string, binary: string }) {
    const { home, binary } = source
    const lock = win32.join(home, 'thread-writer-locks', threadId + '.lock')
    async function check() {
        if (process.platform !== 'win32' || !z.uuid().safeParse(threadId).success ||
            !/^[a-z]:\\/i.test(home) || !/^[a-z]:\\/i.test(binary)) return false
        try {
            const info = await lstat(lock)
            return info.isFile() && !info.isSymbolicLink() && info.nlink === 1 &&
                (await realpath(lock)).toLowerCase() === lock.toLowerCase()
        } catch { return false }
    }
    return {
        check,
        async wake() {
            if (!await check()) throw new Error('No local desktop writer')
            await wakeWindowsQueue(binary, lock, threadId)
        }
    }
}
