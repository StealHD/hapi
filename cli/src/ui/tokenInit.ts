/**
 * Token initialization module
 *
 * Handles CLI_API_TOKEN initialization with priority:
 * 1. Environment variable (highest - allows temporary override)
 * 2. Settings file (~/.hapi/settings.json)
 * 3. Interactive prompt (only when both above are missing)
 */

import chalk from 'chalk'
import { exportHapiHubAuthEnv } from '@/agent/hapiSessionEnv'
import { configuration } from '@/configuration'
import { readSettings } from '@/persistence'
import { initializeApiUrl } from '@/ui/apiUrlInit'
import { selectRunnerAuth } from '@/api/runnerCredentials'
import { loginRunner } from '@/ui/runnerLogin'
import { initializeExtraHeaders } from '@/ui/extraHeadersInit'

/**
 * Initialize CLI API token
 * Must be called before any API operations
 */
export async function initializeToken(): Promise<void> {
    // Initialize API URL first (env > settings.json > default)
    const apiUrlSource = await initializeApiUrl()
    await initializeExtraHeaders()
    const exportApiUrl = apiUrlSource !== 'default'

    // A supplied key must match the saved account before we reuse its device.
    const settings = await readSettings()
    const key = configuration.cliApiToken || settings.cliApiToken
    if (key) {
        selectRunnerAuth(settings, key)
        configuration._setCliApiToken(key)
    } else {
        if (!process.stdin.isTTY) throw new Error('CLI_API_TOKEN is required. Run hapi auth login in an interactive terminal.')
        console.log(chalk.gray(`Hub: ${configuration.apiUrl}`))
        await loginRunner()
    }
    exportHapiHubAuthEnv({ exportApiUrl })
}
