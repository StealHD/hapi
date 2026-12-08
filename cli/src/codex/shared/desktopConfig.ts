import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { configuration } from '@/configuration'

export const desktopBinary = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'
export const desktopDirectory = () => join(configuration.happyHomeDir, 'codex-desktop')
export const desktopFlag = () => join(desktopDirectory(), 'enabled')

export function desktopEnabled(): boolean {
    return process.platform === 'darwin' && (process.env.HAPI_CODEX_DESKTOP === '1'
        || (process.env.HAPI_CODEX_DESKTOP !== '0' && existsSync(desktopFlag())))
}
