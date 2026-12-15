import { mockSessionEvents } from './mockSessionEvents'
import { expect, test, type Page } from '@playwright/test'
import type { AgentState } from '../shared/src/types'

test.use({ serviceWorkers: 'block' })

const itemId = JSON.stringify(['request_user_input_async', 'old-item', 0])
const id = 'codex-async-question:' + JSON.stringify(['thread', itemId])
const prompt = '选择历史版本？'
const option = '旧选项'
const answer = '原电脑已选择的答案'
const input = { isBlocking: false, questions: [{ id: itemId, question: prompt, isOther: true, options: [{ label: option }] }] }
const request = { tool: 'request_user_input', toolCallId: id, arguments: input, desktopAnswer: 'ready' as const }
const expired = { ...request, status: 'canceled' as const, reason: 'expired' }

async function openHistory(page: Page, scenario: 'expired' | 'stale' | 'unconfirmed' | 'queued') {
    const now = Date.now()
    const old = scenario === 'expired'
    const state: AgentState = {
        // A legacy snapshot may contain a request even after it expired.
        requests: { [id]: { ...request, desktopAnswer: old || scenario === 'stale' ? 'ready' : scenario } },
        completedRequests: old ? { [id]: expired } : {},
    }
    const session = {
        id: 'desktop', namespace: 'fixture', seq: 20, createdAt: now, updatedAt: now,
        active: true, activeAt: now, thinking: false, thinkingAt: 0, hasConversationContent: true, contentRevision: 20,
        metadata: { name: '问题历史', machineId: 'mac', host: 'Mac', flavor: 'codex', path: '/work',
            codexSessionId: 'thread', codexDesktop: { mode: 'desktop', home: 'a'.repeat(64), createdAt: now, updatedAt: now } },
        metadataVersion: 1, agentState: state, agentStateVersion: 1,
        pendingRequests: [] as unknown[], pendingRequestsCount: 0, pendingRequestKinds: [], todoProgress: null,
    }
    const messages = Array.from({ length: old ? 20 : 1 }, (_, index) => ({
        id: 'm' + index, seq: index + 1, createdAt: now + index, invokedAt: now + index,
        content: index > 1 ? { role: 'user', content: { type: 'text', text: 'History row ' + index } } : {
            role: 'agent', content: { type: 'codex', data: index === 0
                ? { type: 'tool-call', name: 'request_user_input', callId: id, input }
                : { type: 'tool-call-result', callId: id, output: { status: 'canceled', reason: 'expired' } } },
        },
    }))
    const writes: string[] = []
    let readsAfterReject = 0
    const publish = await mockSessionEvents(page)
    await page.addInitScript(() => {
        Reflect.deleteProperty(Navigator.prototype, 'serviceWorker')
        localStorage.setItem('hapi_access_token::' + location.origin, 'fixture')
        localStorage.setItem('hapi-lang', 'zh-CN')
        Object.defineProperty(navigator, 'standalone', { value: true })
    })
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
        const path = new URL(route.request().url()).pathname
        if (path === '/api/auth') {
            const payload = Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + 3600, ns: 'fixture' })).toString('base64url')
            return route.fulfill({ json: { token: 'fixture.' + payload + '.fixture', user: { id: 'fixture' } } })
        }
        if (path === '/api/sessions') return route.fulfill({ json: { sessions: [session] } })
        if (path === '/api/sessions/desktop') {
            if (writes.length) readsAfterReject++
            return route.fulfill({ json: { session } })
        }
        if (path === '/api/machines') return route.fulfill({ json: { machines: [] } })
        if (path.endsWith('/messages')) return route.fulfill({ json: { messages, page: {
            direction: 'latest', limit: 20, epoch: 1, hasMore: false, snapshotHeadSeq: messages.length, snapshotHeadAt: now + messages.length - 1,
        } } })
        if (path.includes('/permissions/')) {
            writes.push(path)
            session.agentState = { requests: {}, completedRequests: { [id]: expired } }
            session.agentStateVersion++
            return route.fulfill({ status: 409, json: { code: 'permission_request_inactive', error: 'stale question' } })
        }
        return route.fulfill({ json: { success: true, entries: [], sessions: [], providers: [], models: [], commands: [],
            githubPrAwareness: { enabled: false }, inputTranslation: { available: false }, backend: null, accounts: [],
            skills: [], sessionIds: [], settings: {}, peerSpawnDefaults: { agent: 'codex', models: {}, permissionModes: {}, yolo: false } } })
    })
    await page.goto('/sessions/desktop' + (old ? '?pendingRequestId=' + encodeURIComponent(id) : ''))
    const resolved = () => publish({ type: 'session-updated', sessionId: session.id, data: {
        agentState: { version: 3, value: { requests: {}, completedRequests: { [id]: {
            tool: request.tool, toolCallId: id, arguments: input, status: 'resolved', completedAt: now + 10,
            answers: { [itemId]: { answers: ['user_note: ' + answer] } },
        } } } },
    } })
    return { writes, refreshed: () => readsAfterReject, resolved }
}

async function expectHistoryOnly(page: Page) {
    const text = page.getByText(prompt, { exact: true })
    await expect(text).toBeInViewport()
    await expect(text.locator('..')).toHaveText(prompt)
    await expect(page.getByText(option, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('region', { name: '待回复' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: /等待回答|忽略|提交|确认发送/ })).toHaveCount(0)
    await expect(page.getByText(/已取消|等待你的回复|stale question/)).toHaveCount(0)
}

test('an old notification scrolls to the original text and never recreates a pending card', async ({ page }) => {
    const { writes } = await openHistory(page, 'expired')
    await expectHistoryOnly(page)
    await expect(page).toHaveURL(/\/sessions\/desktop$/)
    expect(writes).toEqual([])
})

test('an inactive answer response withdraws the pending panel and refreshes the session', async ({ page }) => {
    const { writes, refreshed } = await openHistory(page, 'stale')
    await page.getByRole('button', { name: '等待回答', exact: true }).click()
    await page.getByRole('region', { name: '待回复' }).getByRole('radio', { name: option }).click()
    expect(writes).toEqual([])
    await page.getByRole('button', { name: '确认发送' }).click()
    await expect.poll(refreshed).toBeGreaterThan(0)
    await expectHistoryOnly(page)
    expect(writes).toEqual(['/api/sessions/desktop/permissions/' + encodeURIComponent(id) + '/answer'])
})

for (const phase of ['queued', 'unconfirmed'] as const) {
    test(phase + ' locks the only answer form until the original native answer arrives', async ({ page }) => {
        const { writes, resolved } = await openHistory(page, phase)
        const label = phase === 'queued' ? '答案已排队' : '答案待确认'
        await page.getByRole('button', { name: label, exact: true }).click()
        const choices = page.getByRole('radio', { name: option })
        await expect(choices).toHaveCount(1)
        await expect(choices).toBeDisabled()
        await resolved()
        await expect(page.getByText(answer, { exact: true })).toBeVisible()
        await expect(choices).toHaveCount(0)
        await expect(page.getByRole('region', { name: '待回复' })).toHaveCount(0)
        expect(writes).toEqual([])
    })
}
