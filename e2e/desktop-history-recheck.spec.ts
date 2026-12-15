import { mockSessionEvents } from './mockSessionEvents'
import { expect, test, type Page, type Route } from '@playwright/test'

test.use({ serviceWorkers: 'block' })

async function mockDesktop(page: Page, diverged = true, archived = false) {
    // Use the real session route, message store and composer, with a local Hub fixture.
    const now = Date.now()
    const session = {
        id: 'desktop', namespace: 'fixture', seq: 20, createdAt: now, updatedAt: now,
        active: !diverged && !archived, activeAt: now, thinking: false, thinkingAt: 0,
        hasConversationContent: true, contentRevision: 20,
        metadata: {
            name: 'Desktop chat', path: '/work', host: 'Mac', machineId: 'mac', flavor: 'codex',
            codexSessionId: 'thread', conversationHistoryDiverged: diverged,
            lifecycleState: archived ? 'archived' : undefined,
            codexDesktop: { mode: 'desktop', home: 'a'.repeat(64), createdAt: now, updatedAt: now },
        },
        metadataVersion: 1, agentStateVersion: 1,
        agentState: { requests: { approval: { tool: 'Bash', createdAt: now + 100, arguments: { command: 'git status' } } } },
        pendingRequests: [{ id: 'approval', kind: 'permission', tool: 'Bash', since: now + 100 }],
        pendingRequestKinds: ['permission'], pendingRequestsCount: 1, todoProgress: null,
    }
    const messages = Array.from({ length: 20 }, (_, i) => ({
        id: 'm' + i, seq: i + 1, createdAt: now + i, invokedAt: now + i,
        content: { role: 'user', content: { type: 'text', text: 'History row ' + (i + 1) } },
    }))
    const opens: unknown[] = []
    const limits: string[] = []
    const writes: string[] = []
    let complete!: (success: boolean) => void
    const result = new Promise<boolean>(resolve => { complete = resolve })
    const publish = await mockSessionEvents(page)
    await page.clock.install()
    await page.addInitScript(standalone => {
        Reflect.deleteProperty(Navigator.prototype, 'serviceWorker')
        localStorage.setItem('hapi_access_token::' + location.origin, 'fixture')
        localStorage.setItem('hapi-lang', 'zh-CN')
        if (standalone) Object.defineProperty(navigator, 'standalone', { value: true })
    }, (page.viewportSize()?.width ?? 0) < 640)
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
        const request = route.request()
        const url = new URL(request.url())
        const path = url.pathname
        if (path === '/api/auth') {
            const payload = Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + 3600, ns: 'fixture' })).toString('base64url')
            return route.fulfill({ json: { token: 'fixture.' + payload + '.fixture', user: { id: 'fixture' } } })
        }
        if (path === '/api/sessions') return route.fulfill({ json: { sessions: [session] } })
        if (path === '/api/sessions/desktop') return route.fulfill({ json: { session } })
        if (path === '/api/machines') return route.fulfill({ json: { machines: [] } })
        if (path.endsWith('/unarchive')) {
            expect(request.method()).toBe('POST')
            writes.push(path)
            session.metadata.lifecycleState = undefined
            session.metadataVersion++
            return route.fulfill({ json: { ok: true } })
        }
        if (path.endsWith('/desktop/open')) {
            expect(request.method()).toBe('POST')
            const body = request.postDataJSON()
            opens.push(body)
            if (body?.recheck) {
                if (!await result) return route.fulfill({ status: 503, json: { code: 'rpc_target_missing', error: 'offline' } })
                session.metadata.conversationHistoryDiverged = false
                session.metadataVersion++
            }
            session.active = true
            return route.fulfill({ json: { ok: true } })
        }
        if (path.endsWith('/messages') && request.method() === 'GET') {
            limits.push(url.searchParams.get('limit') ?? '')
            return route.fulfill({ json: { messages, page: {
                direction: 'latest', limit: 20, epoch: 1, reset: false, hasMore: false,
                nextBeforeSeq: null, nextBeforeAt: null, nextAfterSeq: null, nextAfterAt: null,
                snapshotHeadSeq: 20, snapshotHeadAt: now + 19, readThroughRevision: 20,
            } } })
        }
        if (path.includes('/permissions/') || /\/(messages|resume|reopen)$/.test(path)) writes.push(path)
        return route.fulfill({ json: { success: true, entries: [], sessions: [], providers: [], models: [], commands: [],
            githubPrAwareness: { enabled: false }, inputTranslation: { available: false }, backend: null, accounts: [],
            skills: [], sessionIds: [], settings: {}, peerSpawnDefaults: { agent: 'codex', models: {}, permissionModes: {}, yolo: false } } })
    })
    const composer = page.locator('[data-composer-shortcut-input]').getByRole('textbox')
    const approve = page.getByRole('button', { name: /^(是|允许)$/ })
    const clearDivergence = async () => {
        session.metadata.conversationHistoryDiverged = false
        session.metadata.name = 'Verified desktop'
        session.metadataVersion++
        await publish({
            type: 'session-updated', sessionId: session.id,
            data: { metadata: { version: session.metadataVersion, value: session.metadata } },
        })
    }
    return { opens, limits, writes, complete, composer, approve, clearDivergence, publish }
}

async function scrollToFirstMessage(page: Page) {
    const thread = page.locator('.chat-scroll-y')
    await expect.poll(() => thread.evaluate(el => el.scrollTop)).toBeGreaterThan(100)
    await thread.dispatchEvent('pointerdown', { button: 0, pointerType: 'touch' })
    await thread.evaluate(el => {
        el.scrollTop = 0
        el.dispatchEvent(new Event('scroll'))
    })
    await thread.dispatchEvent('pointerup', { button: 0, pointerType: 'touch' })
    await expect(page.getByText('History row 1', { exact: true })).toBeInViewport()
}

test('shows the latest 20 messages while verifying, then resumes ordinary watch and controls', async ({ page }) => {
    const { opens, limits, writes, complete, composer, approve, clearDivergence } = await mockDesktop(page)
    await page.goto('/sessions/desktop')
    await expect(page.getByText(/正在同步会话…/)).toBeVisible()
    await expect(page.getByText('History row 20', { exact: true })).toBeVisible()
    await expect(composer).toBeDisabled()
    await expect(approve).toBeDisabled()
    await expect(page.getByTestId('native-app-promo-button')).toHaveCount(0)
    expect(limits[0]).toBe('20')
    await scrollToFirstMessage(page)
    await clearDivergence()
    await expect(page).toHaveTitle(/Verified desktop/)
    await expect(page.getByText(/正在同步会话…/)).toBeVisible()
    await expect(composer).toBeDisabled()
    await expect(approve).toBeDisabled()
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    expect(opens).toEqual([{ recheck: true }])
    const before = limits.length
    complete(true)
    await expect(page.getByText('已连接 Mac · 可审批和停止')).toBeVisible()
    await expect(composer).toBeEnabled()
    await expect(approve).toBeEnabled()
    await expect(page.getByText('History row 1', { exact: true })).toBeInViewport()
    expect(limits.length).toBeGreaterThan(before)
    expect(opens).toEqual([{ recheck: true }])
    await page.clock.fastForward(21_000)
    await expect.poll(() => opens).toEqual([{ recheck: true }, null])
    expect(writes).toEqual([])
})

test('a failed check leaves the chat readable without retrying on watch ticks or focus', async ({ page }) => {
    const { opens, writes, complete, composer, approve } = await mockDesktop(page)
    await page.goto('/sessions/desktop')
    await expect(page.getByText(/正在同步会话…/)).toBeVisible()
    complete(false)
    await expect(page.getByText(/Mac 离线 · 重新连接/)).toBeVisible()
    await page.clock.fastForward(45_000)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByText('History row 20', { exact: true })).toBeVisible()
    await expect(page.getByText(/发送时重新连接/)).toHaveCount(0)
    await expect(composer).toBeDisabled()
    await expect(approve).toBeDisabled()
    expect(opens).toEqual([{ recheck: true }])
    expect(writes).toEqual([])

    // Re-enter with the latest page stalled. The local session cache should
    // remain readable even if the conversation cannot be reopened.
    const latest: Route[] = []
    await page.route(url => url.pathname.endsWith('/desktop/messages'), route => { latest.push(route) })
    await page.reload()
    await expect(page.getByText(/Mac 离线 · 重新连接/)).toBeVisible()
    await expect(page.getByText('History row 20', { exact: true })).toBeVisible()
    await scrollToFirstMessage(page)
    expect(latest.length).toBeGreaterThan(0)
    await Promise.all(latest.map(route => route.abort()))
    expect(opens).toEqual([{ recheck: true }, { recheck: true }])
    await expect(composer).toBeDisabled()
})

test('the list has no app promotion or automatic opens, ordinary chats retain bodyless watch', async ({ page }) => {
    const { opens, composer } = await mockDesktop(page, false)
    await page.goto('/sessions')
    await expect(page.getByText('Desktop chat', { exact: true }).first()).toBeVisible()
    await expect(page.getByTestId('native-app-promo-button')).toHaveCount(0)
    expect(opens).toEqual([])
    await page.getByText('Desktop chat', { exact: true }).first().click()
    await expect(composer).toBeEnabled()
    await expect.poll(() => opens).toEqual([null])
    await expect(page.getByTestId('native-app-promo-button')).toHaveCount(0)
    await page.goto('/settings/about')
    await expect(page.getByText('上游项目 HAPI')).toBeVisible()
    await expect(page.locator('a[href*="hapi.run"], a[href*="apps.apple.com"], a[href*="play.google.com"]')).toHaveCount(0)
})

test('a failed startup refreshes once and manual retry uses the already verified desktop', async ({ page }) => {
    const { opens, complete, composer, approve, clearDivergence } = await mockDesktop(page)
    let refreshed = 0
    await page.goto('/sessions/desktop')
    await expect(page.getByText('正在同步会话…')).toBeVisible()
    await clearDivergence()
    await expect(page).toHaveTitle(/Verified desktop/)
    page.on('request', request => {
        if (new URL(request.url()).pathname === '/api/sessions/desktop') refreshed++
    })
    complete(false)
    const retry = page.getByRole('button', { name: 'Mac 离线 · 重新连接' })
    await expect(retry).toBeVisible()
    expect(refreshed).toBe(1)
    await expect(composer).toBeDisabled()
    await expect(approve).toBeDisabled()
    await retry.click()
    await expect(composer).toBeEnabled()
    await expect(approve).toBeEnabled()
    await expect(retry).toHaveCount(0)
    expect(opens).toEqual([{ recheck: true }, null])
})

test('returning online retries the verified session once without a second history check', async ({ page }) => {
    const { opens, complete, composer, clearDivergence } = await mockDesktop(page)
    await page.goto('/sessions/desktop')
    await expect(page.getByText('正在同步会话…')).toBeVisible()
    await clearDivergence()
    await expect(page).toHaveTitle(/Verified desktop/)
    complete(false)
    await expect(page.getByRole('button', { name: 'Mac 离线 · 重新连接' })).toBeVisible()
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
        window.dispatchEvent(new Event('offline'))
    })
    await page.evaluate(() => {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
        window.dispatchEvent(new Event('online'))
        window.dispatchEvent(new Event('online'))
    })
    await expect(composer).toBeEnabled()
    expect(opens).toEqual([{ recheck: true }, null])
})

test('PWA unarchives the selected Mac chat without starting it or sending a message', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 })
    const { composer, opens, writes } = await mockDesktop(page, false, true)
    await page.goto('/sessions/desktop')
    await expect(page.getByText(/请先在右上角菜单中取消归档/)).toBeVisible()
    await expect(composer).toBeDisabled()
    await page.locator('.chat-header-action[aria-haspopup="menu"]').click()
    await expect(page.getByRole('menuitem', { name: '重新打开' })).toHaveCount(0)
    await page.getByRole('menuitem', { name: '取消归档', exact: true }).click()
    await expect(page.getByText(/请先在右上角菜单中取消归档/)).toHaveCount(0)
    await expect(page.getByText('History row 20', { exact: true })).toBeVisible()
    await page.clock.fastForward(30_000)
    expect(opens).toEqual([])
    expect(writes).toEqual(['/api/sessions/desktop/unarchive'])
    await expect(page).toHaveURL(/\/sessions\/desktop$/)
})

test('PWA keeps desktop state and reconnect inside one header control', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 780 })
    const { opens, complete, clearDivergence, composer } = await mockDesktop(page)
    await page.goto('/sessions/desktop')
    const control = page.getByTestId('desktop-control')
    await expect(control).toHaveAccessibleName(/正在同步会话/)
    await expect(page.getByText('正在同步会话…')).toHaveCount(0)
    await expect(composer).toBeDisabled()
    await clearDivergence()
    await expect(page).toHaveTitle(/Verified desktop/)
    complete(false)
    await expect(control).toHaveAttribute('data-control-state', 'runnerUnavailable')
    await control.click()
    const details = page.getByRole('dialog', { name: '控制权' })
    await expect(details).toContainText('Mac 离线')
    expect(opens).toEqual([{ recheck: true }])
    await details.getByRole('button', { name: '重新打开' }).click()
    await expect(composer).toBeEnabled()
    await expect(control).toHaveAccessibleName(/已连接 Mac/)
    await expect(details).toHaveCount(0)
    expect(opens).toEqual([{ recheck: true }, null])
    for (const width of [320, 390, 430]) {
        await page.setViewportSize({ width, height: 760 })
        await expect.poll(() => control.evaluate(button => {
            const rect = button.getBoundingClientRect()
            return Array.from(button.querySelectorAll('.chat-control-icon, .chat-control-dot')).every(item => {
                const icon = item.getBoundingClientRect()
                return !icon.width || (icon.left >= rect.left && icon.right <= rect.right)
            })
        })).toBe(true)
    }
})
