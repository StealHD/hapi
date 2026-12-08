#!/usr/bin/env bun

import { handleDisclaimExecEntry, takeDisclaimFallbackNote } from './runtime/disclaimExec'

async function main(): Promise<void> {
    if (process.argv[2] === '__desktop-worker') {
        const { runDesktopWorker } = await import('./codex/shared/desktopCooperation')
        const { logger } = await import('./ui/logger')
        try { await runDesktopWorker(process.argv[3]) }
        catch (error) { logger.warn('[Codex desktop] worker stopped', error); process.exitCode = 1 }
        return
    }
    if (process.argv[2] === '__desktop-adapter') {
        const { runDesktopAdapter } = await import('./codex/shared/desktopAdapter')
        return runDesktopAdapter(process.argv.slice(3))
    }
    // Before the CLI module graph loads: the macOS responsibility re-exec must
    // happen before any module side effects.
    await handleDisclaimExecEntry()
    const fallbackNote = takeDisclaimFallbackNote()
    // Dependency-free, so `--help` and `--version` work even when HAPI_HOME cannot be created.
    const { captureLauncherPid } = await import('./runtime/launcherPid')
    captureLauncherPid()
    const { runCli } = await import('./commands/runCli')
    if (fallbackNote) {
        try {
            // The logger creates HAPI_HOME; the note is best effort.
            const { logger } = await import('./ui/logger')
            logger.debug(`[WARN] [DISCLAIM] ${fallbackNote}`)
        } catch {
            // The note already went to stderr when the disclaim failed.
        }
    }
    await runCli()
}

void main()
