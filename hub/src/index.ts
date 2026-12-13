import { issueOwnerActivation, startHub } from './startHub'

async function main() {
    if (process.argv[2] === 'mfa') {
        if (process.argv[3] !== 'activation') throw new Error('Usage: hub mfa activation')
        console.log(JSON.stringify(issueOwnerActivation()))
        return
    }
    const hub = await startHub()

    const shutdown = async () => {
        console.log('\nShutting down...')
        await hub.stop()
        process.exit(0)
    }

    process.on('SIGINT', shutdown)
    process.on('SIGTERM', shutdown)

    // Keep process running
    await new Promise(() => {})
}

main().catch((error) => {
    console.error('Fatal error:', error)
    process.exit(1)
})
