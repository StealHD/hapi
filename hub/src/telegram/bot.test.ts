import { describe, expect, it, mock, spyOn } from 'bun:test'
import { HappyBot } from './bot'
import type { SyncEngine } from '../sync/syncEngine'
import type { Store } from '../store'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function createFakeStore(): Store {
    return {
        users: {
            getUsersByPlatformAndNamespace: () => [],
            getUser: () => null
        }
    } as unknown as Store
}

function createBot() {
    const bot = new HappyBot({
        syncEngine: {} as unknown as SyncEngine,
        botToken: '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11',
        publicUrl: 'https://example.com',
        store: createFakeStore()
    })
    return bot
}

describe('HappyBot.start', () => {
    it('logs error and resets isRunning when polling fails', async () => {
        const bot = createBot()
        const innerBot = bot.getBot()

        // Override bot.start to simulate a polling failure
        innerBot.start = mock((): Promise<void> => Promise.reject(new Error('Network failure')))

        const errorSpy = spyOn(console, 'error').mockImplementation(() => {})

        await bot.start()
        // Allow microtask (.catch handler) to run
        await sleep(10)

        expect(errorSpy).toHaveBeenCalledWith(
            '[HAPIBot] Telegram bot polling failed:',
            'Network failure'
        )

        // isRunning should be reset, so start() should work again
        await bot.start()
        expect(innerBot.start).toHaveBeenCalledTimes(2)

        errorSpy.mockRestore()
    })

    it('does not call bot.start twice when already running', async () => {
        const bot = createBot()
        const innerBot = bot.getBot()

        // Simulate a long-running polling that never resolves
        innerBot.start = mock((): Promise<void> => new Promise(() => {}))

        await bot.start()
        await bot.start() // second call should be no-op

        expect(innerBot.start).toHaveBeenCalledTimes(1)
    })
})

describe('Telegram with device verification', () => {
    it('requires the Mini App for legacy callback buttons and sends no session details', async () => {
        const review = mock(() => [])
        const store = {
            users: {
                getUser: () => ({ namespace: 'default' }),
                getUsersByPlatformAndNamespace: () => [{ platformUserId: '42' }]
            },
            mfa: { required: () => true }
        } as unknown as Store
        const bot = new HappyBot({
            syncEngine: { getSessionsByNamespace: review } as unknown as SyncEngine,
            botToken: '123456:test',
            publicUrl: 'https://example.com',
            store
        })
        const inner = bot.getBot()
        inner.botInfo = { id: 123456, is_bot: true, username: 'fixture', first_name: 'fixture' } as typeof inner.botInfo
        const calls: Array<{ method: string; payload: unknown }> = []
        inner.api.config.use(async (_previous, method, payload) => {
            calls.push({ method, payload })
            return { ok: true, result: true } as never
        })
        for (const action of ['ap', 'dn']) {
            await inner.handleUpdate({
                update_id: 1,
                callback_query: {
                    id: 'callback', chat_instance: 'fixture', data: action + ':session:request',
                    from: { id: 42, is_bot: false, first_name: 'test' }
                }
            })
        }
        expect(review).not.toHaveBeenCalled()
        expect(calls.map(c => c.method)).toEqual(['answerCallbackQuery', 'answerCallbackQuery'])
        expect(JSON.stringify(calls)).toContain('device verification')
        await bot.sendPermissionRequest({
            id: 's1', namespace: 'default', active: true, metadata: { name: 'private-session-name' }
        } as Parameters<typeof bot.sendPermissionRequest>[0])
        const sent = JSON.stringify(calls[2])
        expect(sent).toContain('web_app')
        expect(sent).not.toContain('callback_data')
        expect(sent).not.toContain('private-session-name')
    })
})
