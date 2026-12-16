import { mockSessionEvents } from './mockSessionEvents'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AgentStateRequest } from '../shared/src/types'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 393, height: 844 }, serviceWorkers: 'block' })

const questionId = JSON.stringify(['request_user_input_async', 'message-1', 0])
const id = 'codex-async-question:' + JSON.stringify(['thread', questionId])
const secondId = JSON.stringify(['request_user_input_async', 'message-1', 1])
const secondKey = 'codex-async-question:' + JSON.stringify(['thread', secondId])
const secondChoice = { id: secondId, question: '使用哪种颜色？', isOther: true, options: [{ label: '蓝色' }, { label: '绿色' }] }
const choice = { id: questionId, question: '用哪个版本？', isOther: true, options: [{ label: '精简版' }, { label: '完整版' }] }

async function openQuestion(
    page: Page,
    standalone = true,
    initial: 'ready' | 'unconfirmed' = 'ready',
    batch: boolean | 'mixed' = false,
    queued: string[] = [],
    historyCount = 0,
    settings: { mode?: 'queue' | 'desktop'; serviceTier?: string; permissionMode?: string; effort?: string; persistent?: boolean } = {}
) {
    const now = Date.now()
    const history = Array.from({ length: historyCount }, (_, i) => {
        const createdAt = now - (historyCount - i) * 1_000
        return {
            id: `history-${i}`, seq: i + 1, createdAt, invokedAt: createdAt,
            content: { role: 'user', content: { type: 'text', text: `历史消息 ${i + 1}，用于检查阅读位置。` } }
        }
    })
    const messages = [...history, ...queued.map((text, i) => ({
        id: `queued-${i}`, localId: `local-${i}`, seq: historyCount + i + 1, createdAt: now - queued.length + i,
        invokedAt: null, scheduledAt: null, content: { role: 'user', content: { type: 'text', text } }
    }))]
    const request: AgentStateRequest = { tool: 'request_user_input', toolCallId: id, createdAt: now, desktopAnswer: initial,
        desktopQuestionTurnId: batch ? 'turn' : undefined, arguments: { isBlocking: false, questions: [choice] } }
    const requests: Record<string, AgentStateRequest> = { [id]: request }
    if (batch) requests[secondKey] = { ...request, toolCallId: secondKey, arguments: { isBlocking: false, questions: [secondChoice] } }
    if (batch === 'mixed') {
        requests.approval = { tool: 'Bash', createdAt: now + 1, arguments: { command: 'pwd' } }
        requests.blocking = { tool: 'request_user_input', createdAt: now + 2,
            arguments: { isBlocking: true, questions: [{ id: 'must', question: '是否继续？', options: [{ label: '继续' }] }] } }
    }
    const session = {
        id: 'desktop', namespace: 'fixture', seq: Math.max(1, messages.length), createdAt: now, updatedAt: now,
        active: true, activeAt: now, thinking: false, thinkingAt: 0, hasConversationContent: true,
        contentRevision: 1, readState: { version: 1, readRevision: 1, manualUnread: false },
        metadata: { name: '版本选择', machineId: 'mac', host: 'Mac', flavor: 'codex', path: '/work',
            codexSessionId: 'thread', codexDesktop: { mode: settings.mode ?? 'queue', home: 'a'.repeat(64), createdAt: now, updatedAt: now } },
        model: 'gpt-test-session', modelReasoningEffort: settings.effort ?? null,
        serviceTier: settings.serviceTier, permissionMode: settings.permissionMode,
        metadataVersion: 1, agentState: { requests, ...(settings.persistent ? { codexTurnUsage: {
            turnId: 'turn', input: 12000, cached: 8000, output: 800, reasoning: 600, calls: 3, finished: true, durationMs: 206000
        } } : {}) }, agentStateVersion: 1,
        pendingRequests: Object.entries(requests).map(([id, entry]) =>
            ({ id, kind: id === 'approval' ? 'permission' : 'input', tool: entry.tool, since: entry.createdAt })),
        pendingRequestsCount: Object.keys(requests).length,
        pendingRequestKinds: batch === 'mixed' ? ['input', 'permission'] : ['input'], todoProgress: null,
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
    const publish = await mockSessionEvents(page)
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
        if (path === '/api/sessions') return route.fulfill({ json: { sessions: [session] } })
        if (path === '/api/sessions/desktop') return route.fulfill({ json: { session } })
        if (path === '/api/machines') return route.fulfill({ json: { machines: [] } })
        if (settings.mode === 'desktop' && path.endsWith('/codex-models')) {
            return route.fulfill({ json: { success: true, models: [{
                id: session.model, displayName: 'Test model', isDefault: true,
                serviceTiers: ['fast'], defaultReasoningEffort: 'high', supportedReasoningEfforts: settings.persistent
                    ? ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'] : ['low', 'high'],
            }, {
                id: 'alternative', displayName: 'Alternative', isDefault: false,
                serviceTiers: ['fast'], supportedReasoningEfforts: ['low', 'high'],
            }] } })
        }
        if (path.endsWith('/messages')) return route.fulfill({ json: { messages, page: { direction: 'latest', epoch: 0, limit: 50, hasMore: false } } })
        if (settings.persistent && settings.mode === 'desktop' && path.endsWith('/model-reasoning-effort')) {
            const body = route.request().postDataJSON()
            calls.push({ path, body })
            session.modelReasoningEffort = body.modelReasoningEffort ?? 'high'
            return route.fulfill({ json: { ok: true } })
        }
        if (settings.mode === 'desktop' && path.endsWith('/service-tier')) {
            const body = route.request().postDataJSON()
            calls.push({ path, body })
            session.serviceTier = body.serviceTier
            return route.fulfill({ json: { ok: true } })
        }
        if (path.includes('/permissions/')) {
            calls.push({ path, body: route.request().postDataJSON() })
            for (const member of Object.values(requests)) if (member.desktopAnswer) member.desktopAnswer = 'queued'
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
    const label = batch === 'mixed' ? '4 项待处理' : batch ? /等待回答/ : initial === 'ready' ? '等待回答' : '答案待确认'
    const status = page.getByRole('button', { name: label, exact: !batch })
    await expect(status).toBeVisible({ timeout: 15_000 })
    if (standalone && batch !== 'mixed') {
        await expect(status).toHaveAttribute('aria-expanded', initial === 'ready' ? 'false' : 'true')
        await expect(status).toHaveAttribute('aria-controls', /.+/)
        await expect(page.getByRole('button', { name: /待回复/ })).toHaveCount(0)
        if (initial === 'ready') await expect(page.getByRole('region', { name: '待回复' })).toHaveCount(0)
    } else {
        await expect(page.getByRole('button', { name: /待回复/ })).toBeVisible()
    }
    await expect(page.locator('vite-error-overlay')).toHaveCount(0)
    await expect(page.getByText('Mac 持有控制权 · 新消息可排队')).toHaveCount(standalone ? 0 : 1)
    await expect(page.getByText('这些是可选问题，Agent 可以继续工作。')).toHaveCount(0)
    const confirm = () => publish({ type: 'session-updated', sessionId: session.id, data: {
        agentState: { version: 3, value: { requests: {}, completedRequests: { [id]: {
            tool: request.tool, toolCallId: id, arguments: request.arguments, status: 'resolved', completedAt: now + 1,
            answers: { [questionId]: { answers: ['精简版'] } },
        }, ...(batch ? { [secondKey]: {
            ...requests[secondKey], status: 'resolved', completedAt: now + 1,
            answers: { [secondId]: { answers: ['user_note: 橙色'] } },
        } } : {}) } } },
    } })
    return { calls, errors, confirm, status }
}

function expected(answers: string[]) {
    return [{ path: '/api/sessions/desktop/permissions/' + encodeURIComponent(id) + '/answer',
        body: { answers: { [questionId]: { answers } } } }]
}

test('PWA keeps Mac control icon-only and both composer status pills glass at 459px', async ({ page }) => {
    await page.setViewportSize({ width: 459, height: 844 })
    const { calls, errors, status } = await openQuestion(page, true, 'ready', true)
    const control = page.getByTestId('desktop-control')
    await expect(control).toHaveAccessibleName(/Mac 持有控制权/)
    await expect(control).toHaveText('', { useInnerText: true })
    const mac = control.locator('[data-machine-platform="darwin"] .machine-host-logo')
    await expect(mac).toBeVisible()
    await expect(mac).not.toHaveCSS('mask-image', 'none')
    await expect(control.locator('.chat-control-dot')).toBeVisible()
    await expect.poll(() => control.evaluate(button => {
        const { width, height } = button.getBoundingClientRect()
        const radius = getComputedStyle(button).borderTopLeftRadius
        return width > 0 && Math.abs(width - height) <= 1
            && parseFloat(radius) >= (radius.endsWith('%') ? 50 : width / 2)
    })).toBe(true)
    await control.tap()
    const details = page.getByRole('dialog', { name: '控制权' })
    await expect(details).toHaveAttribute('data-chat-glass')
    await expect(details).toContainText('Mac 持有控制权')
    await control.tap()
    await expect(details).toBeHidden()

    const meter = page.getByTestId('codex-turn-usage')
    const panel = page.getByRole('region', { name: '待回复' })
    for (const expanded of [true, false]) {
        await status.tap()
        await expect(status).toHaveAttribute('aria-expanded', String(expanded))
        await expect(panel).toBeVisible({ visible: expanded })
        for (const pill of [status, meter]) {
            await expect(pill).toBeVisible()
            await expect.poll(() => pill.evaluate(node => {
                const lens = node.closest('[data-composer-pill]')?.querySelector(':scope > [data-glass-host]')
                return lens && !lens.contains(node) && lens.hasAttribute('inert') && lens.hasAttribute('data-disabled')
            })).toBe(true)
        }
    }
    expect(calls).toEqual([])
    expect(errors).toEqual([])
})

for (const width of [320, 390, 459]) {
    test(`PWA glass queue and question popover share a stable row at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 320 ? 650 : 844 })
        const queued = ['整理验收记录', '核对排版', '检查历史分页']
        const { calls, errors, status } = await openQuestion(page, true, 'ready', true, queued)
        const toggle = page.getByTestId('queue-toggle')
        const queue = page.getByTestId('queue-panel')
        const panel = page.getByRole('region', { name: '待回复' })
        const meter = page.getByTestId('codex-turn-usage')
        const toolbar = page.getByTestId('composer-toolbar-items')
        const controls = [status, toggle, meter]
        await expect(toggle).toHaveAccessibleName(/排队中.*3/)
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(queue).toBeHidden()
        await expect(page.getByText(queued[0]!, { exact: true })).toBeHidden()
        for (const control of controls) await expect(control).toBeVisible()

        // Check the full glass surfaces, since a text label can still fit
        // when its enclosing pill wraps or overlaps a neighbouring control.
        const readRow = () => Promise.all(controls.map(control => control.evaluate(el => {
            const pill = el.closest('[data-composer-pill]')
            if (!pill) throw new Error('Missing glass host for ' + el.textContent)
            const { x, y, width, height } = pill.getBoundingClientRect()
            return { x, y, right: x + width, bottom: y + height, cx: x + width / 2, cy: y + height / 2 }
        })))
        const initial = await readRow()
        const expectRow = async (surface?: Locator) => {
            await expect.poll(async () => {
                const row = await readRow()
                const tools = await toolbar.boundingBox()
                const box = surface && await surface.boundingBox()
                if (!tools || (surface && !box)) return false
                const gaps = [row[1].x - row[0].right, row[2].x - row[1].right]
                return gaps.every(gap => gap >= 3 && gap <= 10)
                    && Math.abs(gaps[0] - gaps[1]) <= 1
                    && row.every((pill, i) =>
                        pill.x >= -1 && pill.right <= width + 1 && pill.bottom <= tools.y + 1
                        && Math.abs(pill.cy - row[0]!.cy) <= 2
                        && Math.abs(pill.cy - initial[i]!.cy) <= 2
                        && Math.abs(pill.cx - initial[i]!.cx) <= 2
                        && (!box || box.y + box.height <= pill.y + 1)
                    )
            }).toBe(true)
        }
        await expectRow()
        await toggle.tap()
        await expect(toggle).toHaveAttribute('aria-expanded', 'true')
        await expect(queue.getByRole('listitem')).toHaveCount(queued.length)
        await expect(queue).toContainText(queued[0]!)
        await expect(queue).toContainText(queued[2]!)
        await expect(queue.getByRole('button', { name: 'Edit queued message' }).first()).toBeVisible()
        await expect(queue.getByRole('button', { name: 'Cancel queued message' }).first()).toBeVisible()
        await expectRow(queue)
        await toggle.tap()
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(queue).toBeHidden()

        await status.tap()
        await expect(panel.getByText(choice.question)).toBeInViewport({ ratio: 0.95 })
        await expectRow(panel)
        const first = panel.getByRole('radio', { name: '精简版' })
        await first.tap()
        await toggle.tap()
        await expect(panel).toBeHidden()
        await expect(status).toHaveAttribute('aria-expanded', 'false')
        await expect(queue).toBeVisible()
        await expectRow(queue)

        await status.tap()
        await expect(queue).toBeHidden()
        await expect(toggle).toHaveAttribute('aria-expanded', 'false')
        await expect(first).toHaveAttribute('aria-checked', 'true')
        await panel.getByRole('button', { name: '下一题' }).tap()
        const second = panel.getByRole('radio', { name: '蓝色' })
        await second.tap()
        const send = panel.getByRole('button', { name: '确认发送' })
        await expect(send).toBeEnabled()
        await expect(send).toBeInViewport({ ratio: 0.95 })
        await expectRow(panel)
        await status.tap()
        await expect(panel).toBeHidden()
        await expect(status).toHaveAttribute('aria-expanded', 'false')
        await status.tap()
        await expect(second).toHaveAttribute('aria-checked', 'true')
        await status.tap()
        await expect(panel).toBeHidden()
        await expectRow()
        expect(calls).toEqual([])
        expect(errors).toEqual([])
    })
}

async function watchTranscript(viewport: Locator) {
    // Measure every frame, including the opening and closing transitions.
    // Restoring scrollTop at the end would still cause a visible jump.
    const watch = await viewport.evaluateHandle(async el => {
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
        const card = document.querySelector('[data-testid="composer-card"]')!
        const top = el.getBoundingClientRect().top
        const bottom = document.querySelector('.chat-composer-status')!.getBoundingClientRect().top
        const anchor = Array.from(el.querySelectorAll('[id^="hapi-message-user-text:history-"]')).find(row => {
            const rect = row.getBoundingClientRect()
            return rect.top > top && rect.bottom < bottom
        })
        if (!anchor) throw new Error('No visible history message to measure')
        const status = document.querySelector('.chat-composer-status')!
        const toolbar = document.querySelector('[data-composer-toolbar]')!
        const read = () => ({
            scrollTop: el.scrollTop,
            scrollHeight: el.scrollHeight,
            messageTop: anchor.getBoundingClientRect().top,
            cardTop: card.getBoundingClientRect().top,
            statusTop: status.getBoundingClientRect().top,
            toolbarTop: toolbar.getBoundingClientRect().top,
        })
        const start = read()
        const drift = { scrollTop: 0, scrollHeight: 0, messageTop: 0, cardTop: 0, statusTop: 0, toolbarTop: 0 }
        let frame = 0
        const sample = () => {
            const value = read()
            for (const key of Object.keys(start) as (keyof typeof start)[]) {
                drift[key] = Math.max(drift[key], Math.abs(value[key] - start[key]))
            }
            frame = requestAnimationFrame(sample)
        }
        sample()
        return () => {
            cancelAnimationFrame(frame)
            return drift
        }
    })
    return async () => {
        const drift = await watch.evaluate(stop => stop())
        await watch.dispose()
        for (const [key, delta] of Object.entries(drift)) {
            expect(delta, `${key} changed while opening, switching or closing a composer panel`).toBeLessThanOrEqual(1)
        }
    }
}

for (const position of ['latest', 'history'] as const) {
    test(`PWA status panels overlay the transcript without moving the ${position} reading position`, async ({ page }) => {
        const { status, calls, errors } = await openQuestion(page, true, 'ready', true, ['排队一', '排队二'], 18)
        const viewport = page.locator('.chat-scroll-y')
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await expect.poll(() => viewport.evaluate(el =>
            el.scrollTop > 400 && el.scrollHeight - el.clientHeight - el.scrollTop <= 2
        )).toBe(true)
        if (position === 'history') {
            await viewport.dispatchEvent('pointerdown', { button: 0, pointerType: 'touch' })
            await viewport.evaluate(el => {
                el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) / 2)
                el.dispatchEvent(new Event('scroll'))
            })
            await viewport.dispatchEvent('pointerup', { button: 0, pointerType: 'touch' })
            await expect.poll(() => viewport.evaluate(el =>
                el.scrollTop > 100 && el.scrollHeight - el.clientHeight - el.scrollTop > 100
            )).toBe(true)
        }

        const jump = page.locator('[data-chat-jump]')
        if (position === 'history') await expect(jump).toBeVisible()

        const expectStable = await watchTranscript(viewport)
        const modelButton = page.getByTestId('host-model-trigger')
        for (const [button, kind] of [
            [status, 'questions'],
            [page.getByTestId('queue-toggle'), 'queue'],
            [modelButton, 'model'],
        ] as const) {
            await button.tap()
            const panel = page.locator(`[data-composer-panel="${kind}"]`)
            await expect(panel).toBeVisible()
            await expect(jump).toBeHidden()
            await expect.poll(() => panel.evaluate(el => {
                const rect = el.getBoundingClientRect()
                return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
                    && getComputedStyle(el).opacity === '1'
            })).toBe(true)
        }
        await modelButton.tap()
        await expect(page.locator('[data-composer-panel="model"]')).toBeHidden()
        if (position === 'history') await expect(jump).toBeVisible()
        await expectStable()
        expect(calls).toEqual([])
        expect(errors).toEqual([])
    })
}

for (const { width, expanded } of [
    { width: 320, expanded: false },
    { width: 450, expanded: false },
    { width: 390, expanded: true },
]) {
    test(`PWA composer pickers toggle above their original controls at ${width}px${expanded ? ' (expanded)' : ''}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 })
        // Keep both triggers within thumb reach even on the narrowest toolbar.
        if (width < 450) await page.addInitScript(() => {
            localStorage.setItem('hapi-composer-toolbar-layout', JSON.stringify({
                mode: 'left', left: ['attachment', 'schedule', 'expand', 'permission', 'context'], right: [], hidden: [],
            }))
        })
        let fileChoosers = 0
        page.on('filechooser', () => { fileChoosers++ })
        const { status, calls, errors } = await openQuestion(page, true, 'ready', true, ['稍后发送'], 18)
        const viewport = page.locator('.chat-scroll-y')
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        await expect.poll(() => viewport.evaluate(el =>
            el.scrollTop > 400 && el.scrollHeight - el.clientHeight - el.scrollTop <= 2
        )).toBe(true)
        if (expanded) {
            await page.locator('[data-composer-item="expand"] button').tap()
            await expect(page.getByTestId('composer-shell')).toHaveAttribute('data-expanded', 'true')
        }
        const editor = page.getByTestId('composer-card').getByRole('textbox')
        await editor.fill('保留草稿')
        const question = page.getByRole('region', { name: '待回复' })
        const option = question.getByRole('radio', { name: '精简版' })
        await status.tap()
        await option.tap()
        await question.getByRole('button', { name: '添加备注' }).tap()
        const note = question.getByRole('textbox')
        await note.fill('保留备注')
        const expectStable = expanded ? null : await watchTranscript(viewport)

        const plus = page.getByTestId('composer-attachment-picker-trigger')
        const clock = page.getByTestId('composer-toolbar-items').getByRole('button', { name: '定时发送', exact: true })
        const attachments = page.getByTestId('composer-attachment-picker')
        const schedule = page.getByRole('dialog', { name: '定时发送' })
        const expectTray = async (panel: Locator, other: Locator) => {
            await expect(panel).toBeVisible()
            await expect(other).toBeHidden()
            await expect.poll(() => panel.evaluate((el, expanded) => {
                const rect = el.getBoundingClientRect()
                const row = document.querySelector('.chat-composer-status')!.getBoundingClientRect()
                const card = document.querySelector('[data-testid="composer-card"]')!.getBoundingClientRect()
                const tools = document.querySelector('[data-testid="composer-toolbar-items"]')!.getBoundingClientRect()
                return rect.top >= -1 && rect.left >= -1 && rect.right <= innerWidth + 1
                    && (expanded
                        ? rect.top >= row.bottom - 1 && rect.bottom <= tools.top + 1
                        : rect.bottom <= Math.min(row.top, card.top) + 1)
            }, expanded)).toBe(true)
        }

        await plus.tap()
        await expectTray(attachments, schedule)
        await expect(attachments).toHaveRole('dialog')
        await expect(attachments).toHaveAccessibleName('添加附件')
        const card = (await page.getByTestId('composer-card').boundingBox())!
        const panel = (await attachments.boundingBox())!
        expect(panel.x).toBeCloseTo(card.x, 0)
        expect(panel.width).toBeCloseTo(card.width, 0)
        const widths = await attachments.getByRole('button').evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().width))
        expect(widths).toHaveLength(3)
        expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1)
        for (const name of ['相册', '拍照', '文件']) {
            await expect(attachments.getByRole('button', { name })).toBeInViewport({ ratio: 0.95 })
        }
        await plus.tap()
        await expect(attachments).toBeHidden()
        await clock.tap()
        await expectTray(schedule, attachments)
        await expect(schedule.getByText('相对时间')).toBeVisible()
        await expect(schedule.getByText('指定时间')).toBeVisible()
        await clock.tap()
        await expect(schedule).toBeHidden()

        await plus.tap()
        await expectTray(attachments, schedule)
        await clock.tap()
        await expectTray(schedule, attachments)
        await plus.tap()
        await expectTray(attachments, schedule)
        await status.tap()
        await expect(attachments).toBeHidden()
        await expect(schedule).toBeHidden()
        await expect(option).toHaveAttribute('aria-checked', 'true')
        await expect(note).toHaveValue('保留备注')
        await expect.poll(() => editor.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent))
            .toContain('保留草稿')
        await expectStable?.()
        expect(fileChoosers).toBe(0)
        expect(calls).toEqual([])
        expect(errors).toEqual([])
    })
}

test('PWA status controls and open panels share the drawer glass without pale option fills', async ({ page }) => {
    await page.setViewportSize({ width: 450, height: 844 })
    await page.addInitScript(() => {
        localStorage.setItem('hapi-appearance', 'dark')
        localStorage.setItem('hapi.fue.v1.scratchlist-toggle', '1')
    })
    const { status } = await openQuestion(page, true, 'ready', true, ['排队一', '排队二'])
    const scratch = page.locator('[data-composer-item="scratchlist"] button')
    const drawer = page.getByTestId('scratchlist-drawer')
    const material = (element: Element) => {
        const style = getComputedStyle(element)
        return [style.getPropertyValue('--glass-tint'), style.outlineColor, style.outlineStyle, style.outlineWidth]
    }
    await scratch.tap()
    const reference = await drawer.evaluate(material)
    expect(reference[0]).toBeTruthy()
    expect(reference[2]).toBe('solid')
    const pills = page.locator('.chat-composer-status .composer-glass')
    await expect(pills).toHaveCount(3)
    for (const pill of await pills.all()) expect(await pill.evaluate(material)).toEqual(reference)
    await page.getByTestId('queue-toggle').tap()
    await expect(drawer).toBeVisible()
    expect(await page.getByTestId('queue-panel').locator('.composer-glass').evaluate(material)).toEqual(reference)
    await scratch.tap()

    for (const [trigger, panel, option] of [
        [status, '.chat-question-popover > .composer-glass', '.chat-question-choice'],
        [page.getByTestId('host-model-trigger'), '.chat-host-model > .composer-glass', null],
        [page.getByTestId('composer-attachment-picker-trigger'), '.composer-source-panel', '.composer-source-action'],
        [page.locator('[data-composer-item="schedule"] button'), '.composer-schedule-panel', '.composer-schedule-preset'],
    ] as const) {
        await trigger.tap()
        await expect(page.locator(panel)).toBeVisible()
        expect(await page.locator(panel).evaluate(material)).toEqual(reference)
        if (!option) continue
        // Sample the actual fill including alpha over black, so a translucent
        // white layer is caught even when WebKit serializes it as color(srgb).
        const brightness = await page.locator(option).first().evaluate(element => {
            const ctx = document.createElement('canvas').getContext('2d')!
            ctx.fillRect(0, 0, 1, 1)
            ctx.fillStyle = getComputedStyle(element).backgroundColor
            ctx.fillRect(0, 0, 1, 1)
            return Math.max(...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
        })
        expect(brightness).toBeLessThan(12)
    }
})

test('PWA focus and scroll requests cannot shift the glass inside the composer', async ({ page }) => {
    await openQuestion(page)
    const card = page.getByTestId('composer-card')
    const plus = page.getByTestId('composer-attachment-picker-trigger')
    const readPosition = () => card.evaluate(el => {
        const toolbar = el.querySelector('[data-composer-toolbar]')!
        const clearance = el.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().bottom
        return { clearance, scrollTop: el.scrollTop }
    })
    await expect(plus).toBeVisible()
    const initial = await readPosition()
    expect(initial.scrollTop).toBe(0)
    await plus.focus()
    await plus.evaluate(el => el.scrollIntoView({ block: 'center' }))
    // The lens overscans the host. An overflow-hidden host scrolls into that
    // extra 10px while the focus outline stays fixed.
    await card.evaluate(el => el.scrollTo({ top: 20 }))
    expect(await readPosition()).toEqual(initial)
    await plus.tap()
    await expect(page.getByTestId('composer-attachment-picker')).toBeVisible()
    expect(await readPosition()).toEqual(initial)
})

test('PWA pickers preserve scratchlist routing and only act on an explicit choice', async ({ page }) => {
    await page.setViewportSize({ width: 450, height: 800 })
    await page.addInitScript(() => localStorage.setItem('hapi.fue.v1.scratchlist-toggle', '1'))
    const { calls, errors } = await openQuestion(page)
    const plus = page.getByTestId('composer-attachment-picker-trigger')
    const clock = page.locator('[data-composer-item="schedule"] button')
    const scratch = page.locator('[data-composer-item="scratchlist"] button')
    const drawer = page.getByTestId('scratchlist-drawer')
    const picker = page.getByTestId('composer-attachment-picker')
    await scratch.tap()
    await expect(drawer).toBeVisible()
    await plus.tap()
    await expect(drawer).toBeHidden()
    await expect(scratch).toHaveAttribute('aria-pressed', 'true')
    await expect(plus).toHaveAttribute('aria-expanded', 'true')
    await picker.getByRole('button', { name: '文件' }).press('Escape')
    await expect(plus).toBeFocused()
    await expect(drawer).toBeVisible()
    await scratch.tap()

    for (const [name, accept, multiple, capture] of [
        ['相册', 'image/*', true, null],
        ['拍照', 'image/*', false, 'environment'],
        ['文件', '*/*', true, null],
    ] as const) {
        await plus.tap()
        const [chooser] = await Promise.all([
            page.waitForEvent('filechooser'),
            picker.getByRole('button', { name }).tap(),
        ])
        expect(chooser.isMultiple()).toBe(multiple)
        expect(await chooser.element().getAttribute('accept')).toBe(accept)
        expect(await chooser.element().getAttribute('capture')).toBe(capture)
        await expect(picker).toBeHidden()
    }

    await clock.tap()
    await expect(clock).toHaveAttribute('aria-expanded', 'true')
    await expect(clock).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('dialog', { name: '定时发送' }).getByRole('button', { name: '+5m' }).tap()
    await expect(clock).toHaveAttribute('aria-expanded', 'false')
    await expect(clock).toHaveAttribute('aria-pressed', 'true')
    await expect(plus).toBeDisabled()
    await clock.tap()
    await expect(clock).toHaveAttribute('aria-pressed', 'false')
    await expect(plus).toBeEnabled()
    expect(calls).toEqual([])
    expect(errors).toEqual([])
})

test('a shrinking PWA viewport keeps a focused note and the question buttons reachable', async ({ page }) => {
    const { status, calls } = await openQuestion(page, true, 'ready', true, [], 18)
    await status.tap()
    const panel = page.getByRole('region', { name: '待回复' })
    await panel.getByRole('radio', { name: '精简版' }).tap()
    await panel.getByRole('button', { name: '添加备注' }).tap()
    const field = panel.getByRole('textbox')
    await field.fill('键盘打开时保留')
    await page.setViewportSize({ width: 390, height: 410 })
    await expect(field).toBeFocused()
    await expect(field).toBeInViewport({ ratio: 0.95 })
    const next = panel.getByRole('button', { name: '下一题' })
    await expect(next).toBeInViewport({ ratio: 1 })
    await expect.poll(() => next.evaluate(button => {
        const bounds = button.getBoundingClientRect()
        const controls = document.querySelector('.chat-composer-status')!.getBoundingClientRect()
        return bounds.bottom <= controls.top && button.contains(
            document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
        )
    })).toBe(true)
    await next.tap()
    await panel.getByRole('button', { name: '上一题' }).tap()
    await expect(field).toHaveValue('键盘打开时保留')
    expect(calls).toEqual([])
})

test('the expanded PWA editor keeps every status panel in front of the unsent draft', async ({ page }) => {
    const { status, calls } = await openQuestion(page, true, 'ready', true, ['稍后发送'])
    const shell = page.getByTestId('composer-shell')
    const expand = page.locator('[data-composer-item="expand"] button')
    await expand.tap()
    await expect(shell).toHaveAttribute('data-expanded', 'true')
    const editor = page.getByTestId('composer-card').getByRole('textbox')
    await editor.fill('保留草稿')
    const card = page.getByTestId('composer-card')
    const initial = (await card.boundingBox())!
    const inputTop = (await editor.boundingBox())!.y
    const triggers = [
        [page.getByTestId('host-model-trigger'), 'model'],
        [page.getByTestId('queue-toggle'), 'queue'],
        [status, 'questions'],
    ] as const
    for (const [button, kind] of triggers) {
        await button.tap()
        const panel = page.locator(`[data-composer-panel="${kind}"]`)
        await expect(panel).toBeVisible()
        await expect.poll(() => panel.evaluate((el, start) => {
            const rect = el.getBoundingClientRect()
            const card = document.querySelector('[data-testid="composer-card"]')!.getBoundingClientRect()
            const row = document.querySelector('.chat-composer-status')!.getBoundingClientRect()
            return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
                && rect.top >= row.bottom - 1 && rect.bottom > card.top
                && Math.abs(card.top - start.y) <= 1 && Math.abs(card.height - start.height) <= 1
        }, initial)).toBe(true)
        expect(Math.abs((await editor.boundingBox())!.y - inputTop)).toBeLessThanOrEqual(1)
    }
    await status.tap()
    await expect(editor).toBeVisible()
    await expect.poll(() => editor.evaluate(el => el instanceof HTMLTextAreaElement ? el.value : el.textContent))
        .toContain('保留草稿')
    await expand.tap()
    await expect(shell).not.toHaveAttribute('data-expanded', 'true')
    expect(calls).toEqual([])
})

test('holding an answer near the edge does not move its hit target or light the panel', async ({ page }) => {
    const { status, calls } = await openQuestion(page)
    await status.tap()
    const panel = page.getByRole('region', { name: '待回复' })
    const choice = panel.getByRole('radio', { name: '完整版' })
    await expect(choice).toBeVisible()
    await expect.poll(() => panel.evaluate(el => getComputedStyle(el).transform)).toBe('none')
    const glass = panel.locator(':scope > [data-glass-host]')
    await expect(glass).toHaveAttribute('inert')
    await expect(glass).toHaveAttribute('data-disabled')
    await expect(choice).not.toHaveAttribute('data-glass-pick')
    const bounds = (await choice.boundingBox())!
    // A fixed pointer in the first 6px would leave the old shrunken option.
    await page.mouse.move(bounds.x + 6, bounds.y + bounds.height / 2)
    await page.mouse.down()
    try {
        await choice.evaluate(async el => {
            await Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {})))
        })
        const pressed = (await choice.boundingBox())!
        expect(Math.abs(pressed.width - bounds.width)).toBeLessThan(1)
        expect(Math.abs(pressed.x - bounds.x)).toBeLessThan(1)
    } finally {
        await page.mouse.up()
    }
    await expect(choice).toHaveAttribute('aria-checked', 'true')
    expect(calls).toEqual([])
})

// Sample before tapping. A final bounding box alone misses scale or translation
// during entry. Radix measures the content offscreen before placing it.
async function expectSteadyOpening(page: Page, trigger: Locator, selector: string) {
    const watch = await page.evaluateHandle(selector => {
        const frames: number[][] = []
        let frame: number
        const sample = () => {
            const rect = document.querySelector(selector)?.getBoundingClientRect()
            if (rect && rect.height && rect.bottom > 0 && rect.top < innerHeight) {
                frames.push([rect.x, rect.y, rect.width, rect.height])
            }
            frame = requestAnimationFrame(sample)
        }
        sample()
        return () => {
            cancelAnimationFrame(frame)
            return frames
        }
    }, selector)
    await trigger.tap()
    const panel = page.locator(selector)
    await expect(panel).toBeVisible()
    await panel.evaluate(async node => {
        await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {})))
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
    const frames = await watch.evaluate(stop => stop())
    await watch.dispose()
    expect(frames.length).toBeGreaterThan(1)
    for (const [index, key] of ['left', 'top', 'width', 'height'].entries()) {
        const values = frames.map(frame => frame[index])
        expect(Math.max(...values) - Math.min(...values), selector + ' ' + key).toBeLessThanOrEqual(1)
    }
    await trigger.tap()
    await expect(panel).toBeHidden()
}

test('PWA model glass separates turn usage, drag commit, Persistent, reset and both original pickers', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const { calls, errors } = await openQuestion(page, true, 'ready', false, [], 0, {
        mode: 'desktop', effort: 'max', persistent: true, permissionMode: 'autoReview'
    })
    const meter = page.getByTestId('codex-turn-usage')
    await expect(meter).toHaveText('12.8K')
    await expect(page.locator('.chat-composer-status')).not.toContainText('Auto')
    await expect(page.getByRole('button', { name: '权限模式 · Auto' })).toBeVisible()
    await expect(meter.locator('svg')).toHaveCount(0)
    await expect(page.locator('.composer-collaboration svg')).toHaveCount(1)
    await meter.tap()
    const usage = page.getByRole('dialog', { name: '本轮 Token 用量' })
    await expect(usage).toHaveAttribute('data-chat-glass')
    await expect(usage).toContainText('12,800')
    await expect(usage).toContainText('03:26')
    await meter.tap()
    const model = page.locator('.codex-model-name')
    await expect(model).toHaveText('Test model')
    await model.tap()
    const glass = page.locator('[data-composer-picker="modelQuick"]')
    await expect(glass).toHaveAttribute('data-chat-glass')
    const slider = glass.getByRole('slider')
    await expect(slider).toHaveValue('4')
    await expect(glass.locator('.codex-model-center strong')).toHaveCSS('font-weight', '500')
    await expect(glass.locator('.codex-model-link')).toHaveCSS('font-weight', '400')
    await expect(glass.locator('.codex-effort-track i')).toHaveCount(6)
    await expect(glass.locator('[data-effect]')).toHaveCount(0)
    const context = page.locator('.composer-context')
    const contextBox = await context.boundingBox()
    const pickerBox = await glass.boundingBox()
    const rect = (await slider.boundingBox())!
    const move = (i: number) => page.mouse.move(rect.x + 14 + (rect.width - 28) * i / 5, rect.y + rect.height / 2)
    await move(4)
    await page.mouse.down()
    await move(3)
    await move(1)
    await expect(slider).toHaveAttribute('aria-valuetext', 'Medium')
    expect(calls).toEqual([])
    await page.mouse.up()
    const effort = page.locator('.composer-model-effort')
    await expect(effort).toHaveText('Medium')
    expect(await context.boundingBox()).toEqual(contextBox)
    const persistent = glass.getByRole('switch', { name: '持续模式' })
    await persistent.tap()
    await expect(persistent).toBeChecked()
    await expect(glass.locator('canvas[data-effect="persistent"]')).toBeVisible()
    await expect(glass).toContainText('使用额度消耗更快')
    await expect(glass.locator('.codex-effort-thumb')).toHaveCount(0)
    await expect(effort).toHaveText('∞')
    expect(await glass.boundingBox()).toEqual(pickerBox)
    expect(await context.boundingBox()).toEqual(contextBox)
    await persistent.tap()
    await expect(effort).toHaveText('Medium')
    await glass.getByRole('button', { name: '恢复默认推理强度' }).tap()
    await expect(effort).toHaveText('High')
    expect(calls.map(call => call.body)).toEqual(['medium','persistent','medium',null].map(modelReasoningEffort => ({ modelReasoningEffort })))
    await glass.locator('.codex-model-link').tap()
    await expect(page.getByRole('button', { name: 'Alternative' })).toBeVisible()
    await effort.tap()
    await expect(page.locator('[data-composer-picker="effort"]')).toBeVisible()
    expect(errors).toEqual([])
})

test('PWA lets a captured drag cross the Persistent switch in either direction exactly once', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const { calls, errors } = await openQuestion(page, true, 'ready', false, [], 0, {
        mode: 'desktop', effort: 'ultra', persistent: true
    })
    const model = page.locator('.codex-model-name')
    await expect(model).toHaveText('Test model')
    await model.tap()
    const quick = page.locator('[data-composer-picker="modelQuick"]')
    const slider = quick.getByRole('slider')
    const toggle = quick.getByRole('switch', { name: '持续模式' })
    const effort = page.locator('.composer-model-effort')
    const moveTo = async (index: number) => {
        const box = (await (index === 6 ? toggle : slider).boundingBox())!
        const x = index === 6 ? box.width / 2 : 13 + (box.width - 26) * index / 5
        await page.mouse.move(box.x + x, box.y + box.height / 2, { steps: 4 })
    }
    await moveTo(5)
    await page.mouse.down()
    await moveTo(6)
    await expect(quick.locator('[data-effect="persistent"]')).toBeVisible()
    await expect(effort).toHaveText('Ultra')
    await moveTo(5)
    await page.mouse.up()
    await expect(quick.locator('[data-effect="ultra"]')).toBeVisible()
    expect(calls).toEqual([])

    await page.mouse.down()
    await moveTo(6)
    expect(calls).toEqual([])
    await page.mouse.up()
    await expect(toggle).toBeChecked()
    await expect(effort).toHaveText('∞')
    await moveTo(6)
    await page.mouse.down()
    await moveTo(4)
    await expect(quick.locator('strong')).toHaveText('Max')
    await expect(effort).toHaveText('∞')
    expect(calls).toHaveLength(1)
    await page.mouse.up()
    await expect(effort).toHaveText('Max')
    await expect(toggle).not.toBeChecked()

    await toggle.tap()
    await expect(effort).toHaveText('∞')
    await toggle.tap()
    await expect(effort).toHaveText('Max')
    expect(calls.map(call => call.body)).toEqual(['persistent', 'max', 'persistent', 'max'].map(modelReasoningEffort => ({ modelReasoningEffort })))
    await quick.locator('.codex-model-link').tap()
    const fast = page.locator('.composer-fast-switch')
    await expect(fast).toHaveCSS('width', '44px')
    await expect(fast).toHaveCSS('height', '44px')
    await expect(fast.locator('svg')).toHaveCSS('width', '17px')
    await expect(fast.locator('svg')).toHaveCSS('height', '17px')
    expect(errors).toEqual([])
})

test('PWA compact model list scrolls within the glass and selects the reported default by id', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await openQuestion(page, true, 'ready', false, [], 0, { mode: 'desktop' })
    const choices = [
        { id: 'gpt-test-session', displayName: 'GPT-6.3-Astra', isDefault: false },
        ...Array.from({ length: 12 }, (_, i) => ({ id: 'catalog-' + i, displayName: 'Model ' + i, isDefault: i === 9 }))
    ]
    await page.route('**/codex-models*', route => route.fulfill({ json: { success: true, models: choices.map(model => ({
        ...model, supportedReasoningEfforts: ['low', 'max'], serviceTiers: ['fast']
    })) } }))
    const writes: unknown[] = []
    await page.route('**/api/sessions/desktop/model', async route => {
        writes.push(route.request().postDataJSON())
        await route.fulfill({ json: { ok: true } })
    })
    await page.reload()
    const trigger = page.locator('.codex-model-name')
    await expect(trigger).toHaveText('GPT-6.3-Astra')
    await trigger.tap()
    await page.locator('.codex-model-link').tap()
    const list = page.getByRole('group', { name: '选择模型' })
    await expect(list).toHaveAttribute('data-chat-glass')
    await expect(list.getByRole('button', { pressed: true })).toHaveText('GPT-6.3 Astra')
    await expect(list.getByRole('button', { name: 'Model 11' })).not.toBeInViewport()
    await expect(list).toHaveCSS('width', '255px')
    await expect(list).toHaveCSS('max-height', '320px')
    const first = list.getByRole('button', { name: /默认.*推荐模型集/ })
    const flash = list.getByRole('switch', { name: '快速模式' })
    const fastBox = (await flash.boundingBox())!
    expect(fastBox.y + fastBox.height).toBeLessThanOrEqual((await first.boundingBox())!.y + .5)
    expect(writes).toEqual([])
    await first.tap()
    await expect.poll(() => writes).toEqual([{ model: 'catalog-9' }])
    await expect(list).toBeHidden()
})

test('PWA configuration feedback stays out of the composer and the transcript flow', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hapi-composer-toolbar-layout', JSON.stringify({
        mode: 'left', left: ['model', 'permission', 'context'], right: [], hidden: [],
    })))
    await openQuestion(page, true, 'ready', false, [], 18, { mode: 'desktop', permissionMode: 'default', effort: 'ultra', persistent: true })
    const viewport = page.locator('.chat-scroll-y')
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await expect.poll(() => viewport.evaluate(el => el.scrollTop > 400)).toBe(true)
    const toolbar = page.getByTestId('composer-toolbar-items')
    const model = toolbar.locator('.codex-model-name')
    const stable = await watchTranscript(viewport)
    for (const [action, label, trigger, option] of [
        ['model', '正在切换模型…', model, page.getByRole('button', { name: 'Alternative' })],
        ['service-tier', '正在切换快速模式…', model, page.getByRole('switch', { name: '快速模式' })],
        ['model-reasoning-effort', '正在调整推理强度…', model, page.locator('.codex-persistent')],
        ['model-reasoning-effort', '正在调整推理强度…', toolbar.locator('.composer-model-effort'), page.locator('[data-composer-picker="effort"]').getByRole('button', { name: 'High', exact: true })],
        ['permission-mode', '正在更新权限…', toolbar.locator('[data-composer-item="permission"] button'), page.getByRole('button', { name: 'Read Only', exact: true })],
    ] as const) {
        let finish!: () => void
        const gate = new Promise<void>(resolve => { finish = resolve })
        await page.route('**/api/sessions/desktop/' + action, async route => {
            await gate
            await route.fulfill({ json: { ok: true } })
        }, { times: 1 })
        const notice = page.locator('.chat-control-notice')
        await trigger.tap()
        try {
            if (action === 'model') await page.locator('.codex-model-link').tap()
            await option.tap()
            await expect(notice).toHaveText(label)
            await expect(notice).toHaveAttribute('data-chat-glass')
            await expect(model).toBeDisabled()
            await expect(toolbar.locator('[data-composer-item="permission"] button')).toHaveCSS('opacity', '1')
            if (trigger === model && action !== 'model') {
                await expect(page.locator('.composer-picker .chat-control-notice')).toBeVisible()
                await expect(option).toBeDisabled()
                for (const control of ['.codex-glass-action[role="switch"]', '.codex-persistent', '.codex-effort-range']) {
                    await expect(page.locator(control)).toHaveCSS('opacity', '1')
                }
            }
            await expect(notice).toBeInViewport({ ratio: 1 })
            expect(await notice.evaluate(el => {
                const box = el.getBoundingClientRect()
                return !el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
            })).toBe(true)
        } finally {
            finish()
        }
        await expect(notice).toHaveCount(0)
        await expect(model).toBeEnabled()
        if (trigger === model && action !== 'model') await model.tap()
    }
    await stable()
})

for (const mode of ['queue', 'desktop'] as const) {
    test(`PWA joins the active Fast glyph to the model with ${mode} control`, async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('hapi-composer-toolbar-layout', JSON.stringify({
            mode: 'left', left: ['fast', 'model', 'context'], right: [], hidden: [],
        })))
        const { calls } = await openQuestion(page, true, 'ready', false, [], 0, { mode, serviceTier: 'fast', effort: 'ultra' })
        const toolbar = page.getByTestId('composer-toolbar-items')
        const model = toolbar.locator('.codex-model-name')
        const bolt = model.locator('svg')
        await expect(toolbar.locator('[data-composer-item="fast"]')).toHaveCount(0)
        await expect(page.locator('[data-fast-status]')).toHaveCount(0)
        await expect(bolt).toBeVisible()
        await expect(model).toHaveCSS('height', '44px')
        await expect(toolbar.locator('.composer-model-effort')).toHaveText('Ultra')
        const color = await model.evaluate(el => getComputedStyle(el).color)
        await expect(toolbar.locator('.composer-model-effort')).not.toHaveCSS('color', color)
        const width = (await model.boundingBox())!.width
        const contextBox = await toolbar.locator('.composer-context').boundingBox()
        const captionBox = await model.locator('span').boundingBox()
        await model.tap()
        await expect(model).toHaveAttribute('aria-expanded', 'true')
        await expect(model).toHaveCSS('color', color)
        const toggle = page.getByRole('switch', { name: '快速模式' })
        if (mode === 'desktop') {
            await expect(page.locator('.composer-picker').getByRole('button', { name: /^(快速|标准)$/ })).toHaveCount(0)
            await expect(toggle).toHaveText('')
            await expect(toggle).toHaveAttribute('aria-checked', 'true')
            await expect(toggle.locator('svg')).toHaveAttribute('fill', 'currentColor')
            await toggle.tap()
            await expect(toggle).toHaveAttribute('aria-checked', 'false')
            await expect(toggle.locator('svg')).toHaveAttribute('fill', 'none')
            await expect(bolt).toHaveCount(0)
            expect((await model.boundingBox())!.width).toBeCloseTo(width, 1)
            expect(await toolbar.locator('.composer-context').boundingBox()).toEqual(contextBox)
            expect(await model.locator('span').boundingBox()).toEqual(captionBox)
            await expect(toolbar.locator('.composer-model-effort')).toHaveText('Ultra')
            await toggle.tap()
            await expect(toggle).toHaveAttribute('aria-checked', 'true')
            await expect(bolt).toBeVisible()
            expect(calls).toEqual(['standard', 'fast'].map(serviceTier => ({
                path: '/api/sessions/desktop/service-tier', body: { serviceTier }
            })))
        } else {
            await expect(toggle).toBeDisabled()
            await expect(toggle).toHaveAttribute('aria-checked', 'true')
            await expect(page.getByRole('slider')).toBeDisabled()
            expect(calls).toEqual([])
        }
        await model.tap()
        await expect(model).toHaveAttribute('aria-expanded', 'false')
    })

    test(`PWA popovers stay in place with ${mode} control`, async ({ page }) => {
        const { errors } = await openQuestion(page, true, 'ready', false, [], 18, { mode, serviceTier: 'fast', permissionMode: 'default' })
        await page.evaluate(() => document.fonts.ready.then(() => undefined))
        const toolbar = page.getByTestId('composer-toolbar-items')
        if (mode === 'desktop') {
            await expect(toolbar.locator('[data-composer-item="model"] button svg')).toBeVisible()
            await expect(toolbar.locator('.codex-model-name')).toHaveText('Test model')
            await expect(toolbar.locator('[data-composer-item="permission"] button')).toBeEnabled()
            await expect(toolbar.locator('[data-host-item]')).toHaveCount(0)
        }
        const transcript = page.locator('.chat-scroll-y')
        await expect.poll(() => transcript.evaluate(el => el.scrollTop > 400)).toBe(true)
        const stable = await watchTranscript(transcript)
        await expectSteadyOpening(page, toolbar.locator('.composer-model-effort'), mode === 'queue' ? '.chat-host-model' : '.composer-picker')
        await expectSteadyOpening(page, toolbar.locator('.composer-context'), '.composer-context-details')
        await expectSteadyOpening(page, page.locator('.chat-header-action[aria-haspopup="menu"]'), '.session-action-surface')
        await stable()
        expect(errors).toEqual([])
    })

    test(`PWA keeps the model and permission slots in their configured groups with ${mode} control`, async ({ page }) => {
        await page.setViewportSize({ width: 430, height: 844 })
        await openQuestion(page, true, 'ready', false, [], 0, { mode, serviceTier: 'fast', permissionMode: 'default' })
        const toolbar = page.getByTestId('composer-toolbar-items')
        const items = toolbar.locator(':scope > [data-composer-item]')
        const left = ['model', 'context']
        const right = ['permission']
        const applyLayout = async (hidden: string[]) => {
            const visible = (item: string) => !hidden.includes(item)
            await page.evaluate(layout => {
                localStorage.setItem('hapi-composer-toolbar-layout', JSON.stringify(layout))
                window.dispatchEvent(new Event('hapi-composer-toolbar-layout-change'))
            }, {
                mode: 'split', left: left.filter(visible), right: [...right, 'fast'].filter(visible),
                hidden: [...hidden, 'attachment', 'settings', 'expand', 'effort', 'terminal', 'abort', 'switch', 'voiceMic', 'scratchlist', 'schedule'],
            })
            await expect.poll(() => items.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-composer-item'))))
                .toEqual([...left, ...right].filter(visible))
        }
        await applyLayout([])
        const permission = toolbar.locator('[data-composer-item="permission"] button')
        const model = toolbar.locator('.codex-model-name')
        await expect(model.locator('svg')).toBeVisible()
        await expect(toolbar.locator('.composer-model-effort')).toHaveCount(0)
        const bounds = (await toolbar.boundingBox())!
        expect((await model.boundingBox())!.x).toBeCloseTo(bounds.x, 0)
        const last = (await permission.boundingBox())!
        expect(last.x + last.width).toBeCloseTo(bounds.x + bounds.width, 0)
        if (mode === 'queue') {
            await model.tap()
            await expect(page.locator('.codex-model-controls')).toBeVisible()
        }
        await applyLayout(['model'])
        await expect(page.locator('.codex-model-controls')).toBeHidden()
        await applyLayout(['permission'])
        await applyLayout(['permission', 'fast', 'model'])
        await applyLayout([])
        await page.reload()
        await expect(toolbar.locator('button')).toHaveCount(3)
        await expect(model).toBeVisible()
        await expect(permission).toBeVisible()
    })
}

test('PWA respects hidden Mac indicators and leaves the remaining ones usable', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('hapi-composer-toolbar-layout', JSON.stringify({
        mode: 'left', left: ['model', 'fast', 'context'], right: [], hidden: ['permission', 'effort'],
    })))
    await openQuestion(page)
    const toolbar = page.getByTestId('composer-toolbar-items')
    await expect(toolbar.locator('[data-host-item="permission"]')).toHaveCount(0)
    await expect(page.getByTestId('host-model-trigger')).toHaveCount(0)
    const model = toolbar.locator('[data-host-item="model"]')
    await expect(model.locator('svg')).toHaveCount(0)
    await model.tap()
    await expect(page.getByRole('switch', { name: '快速模式' })).toBeDisabled()
    await expect(page.getByRole('slider')).toBeDisabled()
    await toolbar.locator('.composer-context').tap()
    await expect(page.locator('.codex-model-controls')).toBeHidden()
    await expect(page.locator('.composer-context-details')).toBeVisible()
})

test('Mac model details preserve a note without sending settings or answers', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 740 })
    const writes: string[] = []
    page.on('request', request => {
        const path = new URL(request.url()).pathname
        if (request.method() !== 'GET' && /\/(?:model|model-reasoning-effort|service-tier|permission-mode|effort|permissions|control|messages)(?:\/|$)/.test(path)) {
            writes.push(path)
        }
    })
    const { status, calls } = await openQuestion(page, true, 'ready', false, [], 0, { serviceTier: 'fast', permissionMode: 'read-only' })
    const effort = page.getByTestId('host-model-trigger')
    const toolbar = page.getByTestId('composer-toolbar-items')
    const shield = toolbar.locator('[data-composer-item="permission"] button')
    const model = toolbar.locator('.codex-model-name')
    await expect(model.locator('svg')).toBeVisible()
    await expect(shield).toHaveAttribute('data-tone', 'warning')
    await expect(model).toHaveText('gpt-test-session')
    for (const [button, title, value] of [
        [shield, '权限模式', '只读'], [model, '模型', 'gpt-test-session'],
    ] as const) {
        await button.tap()
        if (button === model) {
            await expect(page.locator('.codex-model-link')).toHaveText(value)
            await expect(page.locator('.codex-model-link')).toBeDisabled()
            await expect(page.getByRole('slider')).toBeDisabled()
        } else {
            const info = page.getByRole('region', { name: title, exact: true })
            await expect(info.locator('dd').first()).toHaveText(value)
        }
        await expect(button).toHaveAttribute('aria-expanded', 'true')
        await expect(toolbar.locator('[data-host-item][aria-expanded="true"]')).toHaveCount(1)
        await expect(effort).toHaveAttribute('aria-expanded', 'false')
    }
    await model.focus()
    await page.keyboard.press('Escape')
    await expect(model).toBeFocused()
    await expect(page.locator('.codex-model-controls')).toBeHidden()
    await expect(page.locator('.chat-host-model')).toBeHidden()
    await shield.tap()
    await shield.tap()
    await expect(page.locator('.chat-host-model')).toBeHidden()
    const panel = page.getByRole('region', { name: '待回复' })
    await status.tap()
    await panel.getByRole('radio', { name: '精简版' }).tap()
    await panel.getByRole('button', { name: '添加备注' }).tap()
    await panel.getByRole('textbox').fill('草稿')
    await effort.tap()
    await expect(panel).toBeHidden()
    const details = page.getByRole('region', { name: '模型与推理强度' })
    await expect(details).toContainText('gpt-test-session')
    await expect(details).toContainText('请在控制此会话的 Mac 上修改设置')
    await effort.focus()
    await page.keyboard.press('Escape')
    await expect(details).toBeHidden()
    await expect(effort).toBeFocused()
    await status.tap()
    await expect(details).toBeHidden()
    await expect(panel.getByRole('radio', { name: '精简版' })).toHaveAttribute('aria-checked', 'true')
    await expect(panel.getByRole('textbox')).toHaveValue('草稿')
    expect(writes).toEqual([])
    expect(calls).toEqual([])
})

test('PWA confirms one choice once and locks the panel through reload until SSE confirmation', async ({ page, browserName }) => {
    const { calls, errors, confirm } = await openQuestion(page)
    const status = page.getByRole('button', { name: '等待回答', exact: true })
    const panel = page.getByRole('region', { name: '待回复' })
    await status.tap()
    const choiceButton = panel.getByRole('radio', { name: '精简版' })
    await expect(choiceButton).toBeEnabled()
    const send = panel.getByRole('button', { name: '确认发送' })
    await expect(send).toBeVisible()
    const screenshotDir = process.env.HAPI_SCREENSHOT_DIR
    if (screenshotDir) {
        await mkdir(screenshotDir, { recursive: true })
        await page.screenshot({ path: resolve(screenshotDir, browserName + '-choice.png') })
    }
    await panel.getByRole('radio', { name: '完整版' }).tap()
    await choiceButton.tap()
    await expect(choiceButton).toHaveAttribute('aria-checked', 'true')
    expect(calls).toEqual([])
    await send.tap()
    const queued = page.getByRole('button', { name: '答案已排队', exact: true })
    await expect(queued).toBeVisible()
    await expect(panel.getByText('已排队，轮到这条回答时会自动继续。')).toBeVisible()
    const radios = page.getByRole('radio', { name: '精简版' })
    await expect(radios).toHaveCount(1)
    await expect(radios).toBeDisabled()
    await expect(panel.getByRole('button', { name: '忽略' })).toBeDisabled()
    expect(calls).toEqual(expected(['精简版']))
    if (screenshotDir) await page.screenshot({ path: resolve(screenshotDir, browserName + '-queued.png') })
    await page.reload()
    await queued.tap()
    await expect(choiceButton).toBeDisabled()
    await confirm()
    await expect(panel).toHaveCount(0)
    await expect(page.getByTestId('desktop-control')).toHaveAccessibleName(/Mac 持有控制权/)
    await expect(radios).toHaveCount(0)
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
    await expect(status).toHaveAttribute('aria-expanded', 'false')
    await expect(panel).toHaveCount(0)
    await expect(note).toBeHidden()
    await status.tap()
    await expect(status).toHaveAttribute('aria-expanded', 'true')
    await expect(note).toHaveValue('加上测试')
    await panel.getByRole('radio', { name: '精简版' }).tap()
    expect(calls).toEqual([])
    await panel.getByRole('button', { name: '确认发送' }).tap()
    await expect.poll(() => calls).toEqual(expected(['精简版', 'user_note: 加上测试']))
    await confirm()
    expect(errors).toEqual([])
})

test('ordinary mobile Web opens the only form from transcript text and requires confirmation', async ({ page }) => {
    const { calls, errors, confirm } = await openQuestion(page, false)
    await expect(page.getByRole('radio')).toHaveCount(0)
    await page.getByRole('button', { name: choice.question }).tap()
    await page.getByRole('radio', { name: '精简版' }).tap()
    expect(calls).toEqual([])
    await page.getByRole('button', { name: '确认发送', exact: true }).tap()
    await expect.poll(() => calls).toEqual(expected(['精简版']))
    await confirm()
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
    await confirm()
    expect(errors).toEqual([])
})

test('PWA navigates one same-turn question at a time, keeps both drafts and submits a single structured reply', async ({ page, browserName }) => {
    const { calls, errors, confirm, status } = await openQuestion(page, true, 'ready', true)
    const panel = page.getByRole('region', { name: '待回复' })
    await status.tap()
    await expect(status).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByRole('button', { name: /待回复/ })).toHaveCount(0)
    await expect(page.getByRole('dialog').filter({ hasText: choice.question })).toHaveCount(0)
    await expect(panel.getByText(choice.question)).toBeVisible()
    await expect(panel.getByText(secondChoice.question)).toHaveCount(0)
    const next = panel.getByRole('button', { name: '下一题' })
    const send = panel.getByRole('button', { name: '确认发送' })
    await expect(send).toHaveCount(0)
    const first = panel.getByRole('radio', { name: '精简版' })
    await first.tap()
    await next.tap()
    await expect(panel.getByText(secondChoice.question)).toBeVisible()
    await expect(first).toHaveCount(0)
    await panel.getByRole('radio', { name: /以上都不是/ }).tap()
    const note = panel.getByRole('textbox')
    await note.fill('橙色')
    await status.tap()
    await expect(status).toHaveAttribute('aria-expanded', 'false')
    await expect(panel).toHaveCount(0)
    await expect(note).toBeHidden()
    await status.tap()
    await expect(status).toHaveAttribute('aria-expanded', 'true')
    await expect(note).toHaveValue('橙色')
    await panel.getByRole('button', { name: '上一题' }).tap()
    await expect(first).toHaveAttribute('aria-checked', 'true')
    await next.tap()
    await expect(note).toHaveValue('橙色')
    await expect(send).toBeEnabled()
    await expect(note).toBeInViewport({ ratio: 0.95 })
    expect(calls).toEqual([])
    const screenshotDir = process.env.HAPI_SCREENSHOT_DIR
    if (screenshotDir) {
        await mkdir(screenshotDir, { recursive: true })
        await page.screenshot({ path: resolve(screenshotDir, browserName + '-batch.png') })
    }
    await send.tap()
    await expect(send).toBeDisabled()
    await expect.poll(() => calls).toEqual([{
        path: '/api/sessions/desktop/permissions/' + encodeURIComponent(id) + '/answer',
        body: { turnId: 'turn', answers: {
            [questionId]: { answers: ['精简版'] },
            [secondId]: { answers: ['None of the above', 'user_note: 橙色'] }
        } }
    }])
    await panel.getByRole('button', { name: '上一题' }).tap()
    await expect(first).toBeDisabled()
    await confirm()
    await expect(panel).toHaveCount(0)
    expect(calls).toHaveLength(1)
    expect(errors).toEqual([])
})

test('mixed requests keep the approval and blocking cards in the menu and locate the requested sibling', async ({ page }) => {
    const { calls, errors, status } = await openQuestion(page, false, 'ready', 'mixed')
    await expect(page.getByRole('radio', { name: '继续' })).toBeDisabled()
    await expect(page.getByRole('button', { name: '本会话允许' })).toBeDisabled()
    await status.tap()
    const menu = page.getByRole('dialog').filter({ hasText: choice.question })
    await expect(menu.getByRole('button')).toHaveCount(4)
    await expect(menu.getByRole('button', { name: /需要审批 pwd/ })).toBeVisible()
    await expect(menu.getByRole('button', { name: /等待回答 是否继续/ })).toBeVisible()
    await menu.getByRole('button', { name: /等待回答 使用哪种颜色/ }).tap()
    const panel = page.getByRole('region', { name: '待回复' })
    await expect(panel.getByText(secondChoice.question)).toBeVisible()
    await expect(panel.getByText(choice.question)).toHaveCount(0)
    await expect(panel.getByText('是否继续？')).toHaveCount(0)
    await panel.getByRole('radio', { name: '蓝色' }).tap()
    await panel.getByRole('button', { name: '上一题' }).tap()
    await expect(panel.getByText(choice.question)).toBeVisible()
    expect(calls).toEqual([])
    expect(errors).toEqual([])
})
