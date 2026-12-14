import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 393, height: 844 }, serviceWorkers: 'block' })

const questionId = JSON.stringify(['request_user_input_async', 'message-1', 0])
const id = 'codex-async-question:' + JSON.stringify(['thread', questionId])
const choice = { id: questionId, question: '用哪个版本？', isOther: true, options: [{ label: '精简版' }, { label: '完整版' }] }

async function openQuestion(page: Page, standalone = true, initial: 'ready' | 'unconfirmed' = 'ready') {
    const now = Date.now()
    const request = { tool: 'request_user_input', toolCallId: id, createdAt: now, desktopAnswer: initial as string,
        arguments: { isBlocking: false, questions: [choice] } }
    const session = {
        id: 'desktop', namespace: 'fixture', seq: 1, createdAt: now, updatedAt: now,
        active: true, activeAt: now, thinking: false, thinkingAt: 0, hasConversationContent: true,
        contentRevision: 1, readState: { version: 1, readRevision: 1, manualUnread: false },
        metadata: { name: '版本选择', machineId: 'mac', host: 'Mac', flavor: 'codex', path: '/work',
            codexSessionId: 'thread', codexDesktop: { mode: 'queue', home: 'a'.repeat(64), createdAt: now, updatedAt: now } },
        metadataVersion: 1, agentState: { requests: { [id]: request } }, agentStateVersion: 1,
        pendingRequests: [{ id, kind: 'input', tool: request.tool, since: now }], pendingRequestsCount: 1,
        pendingRequestKinds: ['input'], todoProgress: null,
    }
    const calls: { path: string; body: unknown }[] = []
    const errors: string[] = []
    const recordError = (message: string) => {
        // WebKit reports these document-level layout diagnostics when the chat mounts.
        if (page.context().browser()?.browserType().name() === 'webkit' && (
            message === 'Viewport argument key "interactive-widget" not recognized and ignored.'
            || message === 'ResizeObserver loop completed with undelivered notifications.'
        )) return
        errors.push(message)
    }
    page.on('pageerror', error => recordError(error.message))
    page.on('console', message => {
        if (message.type() === 'error') recordError(message.text())
    })
    let deliver!: (body: string) => void
    const events = new Promise<string>(resolve => { deliver = resolve })
    await page.addInitScript(pwa => {
        // The fixture intercepts every Hub route and intentionally disables SW registration.
        Reflect.deleteProperty(Navigator.prototype, 'serviceWorker')
        localStorage.setItem('hapi_access_token::' + location.origin, 'fixture')
        localStorage.setItem('hapi-lang', 'zh-CN')
        if (pwa) Object.defineProperty(navigator, 'standalone', { value: true })
    }, standalone)
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
        const path = new URL(route.request().url()).pathname
        if (path === '/api/auth') {
            const payload = Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + 3600, ns: 'fixture' })).toString('base64url')
            return route.fulfill({ json: { token: 'fixture.' + payload + '.fixture', user: { id: 'fixture' } } })
        }
        if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: await events })
        if (path === '/api/sessions') return route.fulfill({ json: { sessions: [session] } })
        if (path === '/api/sessions/desktop') return route.fulfill({ json: { session } })
        if (path === '/api/machines') return route.fulfill({ json: { machines: [] } })
        if (path.endsWith('/messages')) return route.fulfill({ json: { messages: [], page: { direction: 'latest', epoch: 0, limit: 50, hasMore: false } } })
        if (path.includes('/permissions/')) {
            calls.push({ path, body: route.request().postDataJSON() })
            request.desktopAnswer = 'queued'
            session.agentStateVersion++
            return route.fulfill({ json: { ok: true, status: 'queued' } })
        }
        if (path === '/api/features') return route.fulfill({ json: { githubPrAwareness: { enabled: false }, inputTranslation: { available: false } } })
        if (path.endsWith('/voice/backend')) return route.fulfill({ json: { backend: null } })
        if (path.endsWith('/agent-quotas')) return route.fulfill({ json: { accounts: [] } })
        return route.fulfill({ json: { success: true, entries: [], sessions: [], providers: [], models: [], commands: [], skills: [], sessionIds: [], settings: {}, peerSpawnDefaults: { agent: 'codex', models: {}, permissionModes: {}, yolo: false } } })
    })
    const target = initial === 'ready' ? '' : '?pendingRequestId=' + encodeURIComponent(id)
    await page.goto('/sessions/desktop' + target)
    await expect(page).toHaveURL(/\/sessions\/desktop/)
    await expect(page).toHaveTitle(/Inkite|版本选择/)
    await expect(page.getByRole('button', { name: initial === 'ready' ? '等待回答' : '答案待确认', exact: true }))
        .toBeVisible({ timeout: 15_000 })
    await expect(page.locator('vite-error-overlay')).toHaveCount(0)
    await expect(page.getByText('Mac 持有控制权 · 新消息可排队')).toHaveCount(standalone ? 0 : 1)
    await expect(page.getByText('这些是可选问题，Agent 可以继续工作。')).toHaveCount(0)
    const confirm = () => deliver('data: ' + JSON.stringify({ type: 'session-updated', sessionId: session.id, data: {
        agentState: { version: 3, value: { requests: {}, completedRequests: { [id]: {
            tool: request.tool, toolCallId: id, arguments: request.arguments, status: 'resolved', completedAt: now + 1,
            answers: { [questionId]: { answers: ['精简版'] } },
        } } } },
    } }) + '\n\n')
    return { calls, errors, confirm }
}

function expected(answers: string[]) {
    return [{ path: '/api/sessions/desktop/permissions/' + encodeURIComponent(id) + '/answer',
        body: { answers: { [questionId]: { answers } } } }]
}

test('PWA sends one choice once and locks both surfaces through reload until SSE confirmation', async ({ page, browserName }) => {
    const { calls, errors, confirm } = await openQuestion(page)
    const status = page.getByRole('button', { name: '等待回答', exact: true })
    const panel = page.getByRole('region', { name: '待回复' })
    await status.tap()
    const choiceButton = panel.getByRole('radio', { name: '精简版' })
    await expect(choiceButton).toBeEnabled()
    await expect(panel.getByRole('button', { name: '提交' })).toHaveCount(0)
    const screenshotDir = process.env.HAPI_SCREENSHOT_DIR
    if (screenshotDir) {
        await mkdir(screenshotDir, { recursive: true })
        await page.screenshot({ path: resolve(screenshotDir, browserName + '-choice.png') })
    }
    await choiceButton.tap()
    const queued = page.getByRole('button', { name: '答案已排队', exact: true })
    await expect(queued).toBeVisible()
    await expect(panel.getByText('已排队，轮到这条回答时会自动继续。')).toBeVisible()
    const both = page.getByRole('radio', { name: '精简版' })
    await expect(both).toHaveCount(2)
    await expect(both.first()).toBeDisabled()
    await expect(both.last()).toBeDisabled()
    await expect(panel.getByRole('button', { name: '忽略' })).toBeDisabled()
    expect(calls).toEqual(expected(['精简版']))
    if (screenshotDir) await page.screenshot({ path: resolve(screenshotDir, browserName + '-queued.png') })
    await page.reload()
    await queued.tap()
    await expect(choiceButton).toBeDisabled()
    confirm()
    await expect(panel).toHaveCount(0)
    await expect(page.getByText('Mac 持有控制权 · 新消息可排队')).toBeVisible()
    await expect(both).toHaveCount(0)
    expect(calls).toEqual(expected(['精简版']))
    expect(errors).toEqual([])
})

test('PWA toggles the active question without losing a note or auto-sending it', async ({ page }) => {
    const { calls, errors, confirm } = await openQuestion(page)
    const status = page.getByRole('button', { name: '等待回答', exact: true })
    const panel = page.getByRole('region', { name: '待回复' })
    await status.tap()
    await panel.getByRole('button', { name: '添加备注' }).tap()
    const note = panel.getByRole('textbox')
    await note.fill('加上测试')
    await status.tap()
    await expect(note).toBeHidden()
    await status.tap()
    await expect(note).toHaveValue('加上测试')
    await panel.getByRole('radio', { name: '精简版' }).tap()
    expect(calls).toEqual([])
    await panel.getByRole('button', { name: '提交' }).tap()
    await expect.poll(() => calls).toEqual(expected(['精简版', 'user_note: 加上测试']))
    confirm()
    expect(errors).toEqual([])
})

test('ordinary mobile Web selects in the transcript and requires Submit', async ({ page }) => {
    const { calls, errors, confirm } = await openQuestion(page, false)
    await page.getByRole('radio', { name: '精简版' }).tap()
    expect(calls).toEqual([])
    await page.getByRole('button', { name: '提交', exact: true }).tap()
    await expect.poll(() => calls).toEqual(expected(['精简版']))
    confirm()
    expect(errors).toEqual([])
})

test('an unconfirmed answer opens from its route and rechecking does not send again', async ({ page }) => {
    const { calls, errors, confirm } = await openQuestion(page, true, 'unconfirmed')
    const panel = page.getByRole('region', { name: '待回复' })
    const button = panel.getByRole('radio', { name: '完整版' })
    await expect(button).toBeVisible()
    await expect(button).toBeDisabled()
    await panel.getByRole('button', { name: '重新检查' }).tap()
    await expect(button).toBeDisabled()
    await page.getByRole('button', { name: '答案待确认', exact: true }).tap()
    await expect(button).toBeHidden()
    expect(calls).toEqual([])
    confirm()
    expect(errors).toEqual([])
})
