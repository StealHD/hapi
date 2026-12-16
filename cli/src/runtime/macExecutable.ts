import { realpathSync } from 'node:fs'

// Resolve once, before a launcher's symlink can be switched to another build.
// Detached jobs and responsibility re-exec must use this same process generation.
export function pinMacExecutable(platform: NodeJS.Platform, main: string, executable: string) {
    if (platform !== 'darwin' || !main.startsWith('/$bunfs/')) return undefined
    return realpathSync(executable)
}

export const macExecutable = pinMacExecutable(process.platform, globalThis.Bun?.main ?? '', process.execPath)
