import { expect, test, type Page } from '@playwright/test'

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'block' })

const projects = ['HAPI', '工作台', '开发文档', '移动客户端', 'InfoHub', '账本', '数据报告', '工具箱', '试验项目', '网站', '归档', '服务监控', '内部文档', '工作记录', '运维脚本']
const dock = (page: Page) => page.getByRole('group', { name: '会话列表操作' })
const findPanel = (page: Page) => page.getByRole('region', { name: '搜索与筛选' })
const findButton = (page: Page) => dock(page).getByRole('button', { name: '搜索与筛选', exact: true })
const windowsRoot = 'D:\\Projects'
const windowsProject = windowsRoot + '\\HAPI'

async function openList(page: Page, options: {
    width?: number
    roots?: boolean
    empty?: boolean
    multipleMachines?: boolean
    archivedPerProject?: number
    eventStream?: Promise<string>
    displayMode?: 'browser' | 'ios' | 'standalone'
} = {}) {
    const now = Date.now()
    const home = 'a'.repeat(64)
    const catalog = { home, projects: projects.map((name, i) => ({ id: 'p' + i, name, roots: ['/projects/' + name] })) }
    const sessions = options.empty ? [] : projects.map((name, i) => ({
        id: 'chat-' + i, namespace: 'fixture', seq: 1, createdAt: now - i * 3600000, updatedAt: now - i * 3600000,
        active: i < 2, activeAt: now, thinking: false, thinkingAt: 0, hasConversationContent: true,
        contentRevision: 1, readState: { version: 1, readRevision: i === 0 ? 0 : 1, manualUnread: false },
        metadata: { name: ['调整手机底部操作栏', '整理快捷创建流程'][i] ?? name + '记录', machineId: 'mac',
            host: 'Mac', flavor: 'codex', path: '/projects/' + name, agentSessionId: 'local-' + i },
        metadataVersion: 1, agentState: null, agentStateVersion: 1, pendingRequests: [], pendingRequestsCount: 0,
        pendingRequestKinds: [], todoProgress: null,
    }))
    const archivedPerProject = options.archivedPerProject ?? 0
    if (archivedPerProject > 0) {
        sessions.push(...sessions.flatMap((session, project) =>
            Array.from({ length: archivedPerProject }, (_, index) => {
                const id = `archive-${project}-${index}`
                const at = now - (projects.length + index) * 3_600_000
                return {
                    ...session, id, active: false, createdAt: at, updatedAt: at,
                    metadata: { ...session.metadata, name: `归档会话 ${project}-${index}`, agentSessionId: id },
                }
            })
        ))
    }
    const mac = {
        id: 'mac', active: true,
        metadata: {
            host: 'Mac', platform: 'darwin', capabilities: ['agent-availability', 'cursor-chat-store-status', 'codexDesktop', 'codexProjectIndex'],
            projectIndexHome: home, workspaceRoots: options.roots === false ? [] : ['/projects'],
            codexProjects: options.empty ? { home, projects: [] } : catalog,
        },
    }
    const windowsHome = 'b'.repeat(64)
    const windows = {
        ...mac, id: 'win',
        metadata: {
            ...mac.metadata, host: 'Windows', platform: 'win32', projectIndexHome: windowsHome, workspaceRoots: [windowsRoot],
            codexProjects: { home: windowsHome, projects: [{ id: 'win-project', name: 'HAPI', roots: [windowsProject] }] },
        },
    }
    if (options.multipleMachines) {
        const windowsSessions = [
            { id: 'win-running', name: 'HAPI 构建中', created: 3, lastMessage: 1, active: true, thinking: true },
            { id: 'win-idle', name: 'HAPI 等待任务', created: 6, lastMessage: 5, active: true, thinking: false },
            { id: 'win-created', name: 'HAPI 部署记录', created: 12, lastMessage: 10, active: false, thinking: false },
            { id: 'win-last-message', name: 'HAPI 回归记录', created: 24, lastMessage: 2, active: false, thinking: false },
        ]
        sessions.push(...windowsSessions.map(item => ({
            ...sessions[0],
            id: item.id, createdAt: now - item.created * 3600000, updatedAt: now - item.lastMessage * 3600000,
            lastUserMessageAt: now - item.lastMessage * 3600000, active: item.active, thinking: item.thinking,
            metadata: { ...sessions[0].metadata, name: item.name, machineId: 'win', host: 'Windows', path: windowsProject, agentSessionId: item.id },
        })))
    }
    await page.setViewportSize({ width: options.width ?? 393, height: 700 })
    await page.addInitScript((displayMode) => {
        localStorage.setItem('hapi_access_token::' + location.origin, 'fixture')
        localStorage.setItem('hapi-lang', 'zh-CN')
        if (displayMode === 'ios') {
            Object.defineProperty(navigator, 'standalone', { value: true })
        }
        if (displayMode === 'standalone') {
            const matchMedia = window.matchMedia.bind(window)
            window.matchMedia = (query) => {
                const result = matchMedia(query)
                if (query === '(display-mode: standalone)') {
                    Object.defineProperty(result, 'matches', { value: true })
                }
                return result
            }
        }
    }, options.displayMode ?? 'ios')
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
        const path = new URL(route.request().url()).pathname
        const session = sessions.find(item => path === '/api/sessions/' + item.id)
        if (path === '/api/auth') {
            const payload = Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + 3600, ns: 'fixture' })).toString('base64url')
            return route.fulfill({ json: { token: 'fixture.' + payload + '.fixture', user: { id: 'fixture' } } })
        }
        if (path === '/api/events') return route.fulfill({
            status: 200, contentType: 'text/event-stream', body: await options.eventStream ?? ': fixture\n\n',
        })
        if (path === '/api/sessions') return route.fulfill({ json: { sessions } })
        if (path === '/api/machines') return route.fulfill({ json: { machines: options.multipleMachines ? [mac, windows] : [mac] } })
        if (path === '/api/features') return route.fulfill({ json: { githubPrAwareness: { enabled: false }, inputTranslation: { available: false } } })
        if (path.endsWith('/voice/backend')) return route.fulfill({ json: { backend: 'browser' } })
        if (path.endsWith('/agent-quotas')) return route.fulfill({ json: { accounts: [] } })
        if (path.endsWith('/read-state')) {
            const { readRevision, expectedVersion } = route.request().postDataJSON()
            return route.fulfill({ json: { readState: { readRevision, version: expectedVersion + 1, manualUnread: false } } })
        }
        if (session) return route.fulfill({ json: { session } })
        if (path.endsWith('/messages')) return route.fulfill({ json: { messages: [], page: { direction: 'latest', epoch: 0, limit: 50, hasMore: false } } })
        if (path.endsWith('/content-search')) return route.fulfill({ json: { results: [], hasPotentiallyIncompleteResults: false } })
        return route.fulfill({ json: { success: true, entries: [], sessions: [], providers: [], models: [], commands: [], skills: [], sessionIds: [], settings: {}, peerSpawnDefaults: { agent: 'codex', models: {}, permissionModes: {}, yolo: false } } })
    })
    await page.goto('/sessions')
    await expect(page.locator('[data-device-id="mac"]')).toBeVisible()
}

test('the PWA list uses the visible bottom and preserves one safe-area inset', async ({ page, browserName }) => {
    const isChromium = browserName === 'chromium'
    if (isChromium) {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Emulation.setSafeAreaInsetsOverride', {
            insets: { top: 59, bottom: 34, left: 0, right: 0 },
        })
    }
    await page.emulateMedia({ colorScheme: 'dark' })
    // The first iOS report can omit the status-bar height even though the
    // standalone page has room for the dock.
    await page.addInitScript(() => {
        Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 641 })
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: 641 })
    })
    await openList(page, { displayMode: 'standalone' })
    // Simulate a stale shared height. The PWA list measures its own viewport.
    await page.addStyleTag({ content: 'html { --app-viewport-height: 638px; }' })
    const topEdge = page.locator('.session-list-pwa-top')
    const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
    const actions = dock(page)
    const visibleBottom = () => actions.evaluate(element => element.getBoundingClientRect().bottom)
    const restingBottom = 700 - (isChromium ? 34 : 8)
    await expect(page.locator('html')).toHaveCSS('overflow-y', 'hidden')
    await expect(topEdge).toHaveCSS('position', 'fixed')
    await expect(topEdge).toHaveCSS('height', isChromium ? '103px' : '12px')
    await expect(topEdge).toHaveCSS('background-color', 'rgb(28, 28, 30)')
    await expect.poll(visibleBottom).toBeCloseTo(restingBottom, 0)

    await page.evaluate(() => {
        const viewport = window.visualViewport!
        Reflect.deleteProperty(viewport, 'height')
        Object.defineProperty(window, 'innerHeight', { configurable: true, value: viewport.height })
        viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(visibleBottom).toBeCloseTo(restingBottom, 0)

    await scroller.evaluate(element => { element.scrollTop = element.scrollHeight })
    expect(await scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    expect((await scroller.boundingBox())!.y).toBeGreaterThanOrEqual((await topEdge.boundingBox())!.height)

    await findButton(page).tap()
    const search = findPanel(page).getByRole('searchbox')
    await expect(search).not.toBeFocused()
    await search.tap()
    await expect(search).toBeFocused()
    await page.evaluate(() => {
        const viewport = window.visualViewport!
        Object.defineProperties(viewport, {
            height: { configurable: true, value: 340 },
            offsetTop: { configurable: true, value: 25 },
        })
        viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(visibleBottom).toBeCloseTo(340 + 25 - 8, 0)
    await search.press('Enter')
    await page.evaluate(() => {
        const viewport = window.visualViewport!
        Reflect.deleteProperty(viewport, 'height')
        Reflect.deleteProperty(viewport, 'offsetTop')
        viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(visibleBottom).toBeCloseTo(restingBottom, 0)
})

test('the PWA dock restores its height when returning to the foreground without a resize', async ({ page }) => {
    await openList(page)
    const visibleBottom = () => dock(page).evaluate(element => element.getBoundingClientRect().bottom)
    const restingBottom = await visibleBottom()

    await findButton(page).tap()
    const search = findPanel(page).getByRole('searchbox')
    await search.tap()
    await page.evaluate(() => {
        const viewport = window.visualViewport!
        Object.defineProperty(viewport, 'height', { configurable: true, value: 340 })
        viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(visibleBottom).toBeCloseTo(340 - 8, 0)

    await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
        Reflect.deleteProperty(window.visualViewport!, 'height')
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
    })
    await expect.poll(visibleBottom).toBeCloseTo(restingBottom, 0)
    await expect(search).toBeVisible()
})

for (const width of [320, 393, 430, 919]) {
    test('keeps accessible actions below the scrolling list at ' + width + 'px', async ({ page }) => {
        await openList(page, { width })
        const actions = dock(page)
        await expect(actions.getByRole('button')).toHaveText(['搜索与筛选', '创建项目', '浏览', '设置'])
        await expect(page.getByTestId('session-list-header-row')).toHaveCount(0)
        const buttons = await actions.getByRole('button').evaluateAll(nodes => nodes.map(node => {
            const { width, height } = node.getBoundingClientRect()
            return { width, height }
        }))
        expect(buttons.every(button => button.width >= 44 && button.height >= 44)).toBe(true)
        const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
        await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
        const lastRow = scroller.locator('[data-device-id] button').last()
        await expect(lastRow).toBeInViewport({ ratio: 1 })
        expect((await lastRow.boundingBox())!.y + (await lastRow.boundingBox())!.height).toBeLessThanOrEqual((await actions.boundingBox())!.y)
        await page.setViewportSize({ width: 920, height: 700 })
        await expect(actions).toHaveCount(0)
        await expect(page.getByTestId('session-list-header-row')).toBeVisible()
    })
}

test('search accepts input, preserves and clears a query, and switches scope', async ({ page }) => {
    await openList(page, { width: 320 })
    const trigger = findButton(page)
    await trigger.tap()
    const panel = findPanel(page)
    const input = panel.getByRole('searchbox')
    await expect(input).not.toBeFocused()
    await input.tap()
    await expect(input).toBeFocused()
    await page.setViewportSize({ width: 320, height: 370 })
    await expect(input).toBeInViewport({ ratio: 1 })
    await expect(dock(page)).toBeInViewport({ ratio: 1 })
    await input.fill('调整手机')
    await expect(page.getByRole('button', { name: /调整手机底部操作栏/ }).first()).toBeVisible()
    await panel.getByRole('button', { name: '搜索范围' }).tap()
    await panel.getByRole('button', { name: '排除', exact: true }).tap()
    await expect(page.getByRole('button', { name: /调整手机底部操作栏/ })).toHaveCount(0)
    await trigger.tap()
    await expect(panel).toHaveCount(0)
    await page.setViewportSize({ width: 320, height: 700 })
    await expect(trigger).toHaveAttribute('data-active', 'true')
    await trigger.tap()
    await expect(input).toHaveValue('调整手机')
    const contentSearch = page.waitForRequest(request => request.url().includes('/api/sessions/content-search'))
    await panel.getByTestId('session-list-search-scope').tap()
    await contentSearch
    await expect(panel.getByTestId('session-list-search-scope')).toHaveAttribute('data-search-scope', 'content')
    await panel.getByRole('button', { name: '清除搜索' }).tap()
    await expect(input).toHaveValue('')
    await trigger.tap()
    await expect(trigger).not.toHaveAttribute('data-active', 'true')
})

test('chooses a date in More and keeps the mark-all confirmation', async ({ page }) => {
    await openList(page)
    const trigger = findButton(page)
    await trigger.tap()
    const panel = findPanel(page)
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: '未读', exact: true }).tap()
    await expect(panel.getByText('匹配 1 条会话')).toBeVisible()
    await panel.getByRole('button', { name: '更多', exact: true }).tap()
    const dateRow = panel.getByRole('button', { name: '日期', exact: true })
    await dateRow.tap()
    const calendar = panel.getByRole('dialog')
    await expect(calendar).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(calendar).toHaveCount(0)
    await expect(dateRow).toBeFocused()
    await dateRow.tap()
    const day = calendar.getByRole('button').filter({ hasText: /^9$/ })
    await day.tap()
    await day.tap()
    await expect(calendar).toHaveCount(0)
    await expect(panel.getByRole('button', { name: /^日期 \d{4}-\d{2}-\d{2}/ })).toBeVisible()
    await panel.getByRole('button', { name: '更多 1', exact: true }).tap()
    await expect(panel.getByRole('button', { name: /^日期/ })).toHaveCount(0)
    await trigger.tap()
    await expect(trigger).toHaveAttribute('data-active', 'true')
    await trigger.tap()
    await panel.getByRole('button', { name: '更多 1', exact: true }).tap()
    await panel.getByRole('button', { name: /全部标为已读/ }).tap()
    await expect(panel).toHaveCount(0)
    const confirm = page.getByRole('dialog', { name: '全部标为已读？' })
    await expect(confirm).toBeVisible()
    const read = page.waitForRequest(request => request.url().endsWith('/chat-0/read-state') && request.method() === 'PUT')
    await confirm.getByRole('button', { name: '确定' }).tap()
    expect((await read).postDataJSON()).toMatchObject({ type: 'read', readRevision: 1 })
    await expect(confirm).toHaveCount(0)
})

test('keeps the list interactive and immediately combines search, machine, status and sort', async ({ page }) => {
    await openList(page, { width: 320, multipleMachines: true })
    const trigger = findButton(page)
    await trigger.tap()
    const panel = findPanel(page)
    const search = panel.getByRole('searchbox')
    await search.fill('HAPI')
    await search.press('Enter')
    await expect(search).not.toBeFocused()
    await expect(panel).toBeVisible()
    const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
    const bounds = (await panel.boundingBox())!
    const listBounds = (await scroller.boundingBox())!
    expect(bounds.height).toBeLessThanOrEqual(700 * 0.35)
    expect(listBounds.y + listBounds.height).toBeLessThanOrEqual(bounds.y)
    const tabs = panel.getByRole('group', { name: '筛选', exact: true })
    await expect(tabs.getByRole('button')).toHaveText(['显示', '主机', '排序'])
    const tabTops = await tabs.getByRole('button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))
    expect(new Set(tabTops).size).toBe(1)
    await expect(panel.getByText('匹配 5 条会话')).toBeVisible()
    await tabs.getByRole('button', { name: '主机', exact: true }).tap()
    await panel.getByRole('button', { name: 'Windows', exact: true }).tap()
    await expect(panel.getByText('匹配 4 条会话')).toBeVisible()
    await expect(page.locator('[data-device-id="mac"]')).toHaveCount(0)

    const project = page.locator('[data-device-id="win"]').getByRole('button', { name: /HAPI 在此目录新建会话/ })
    await expect(project).toHaveAttribute('aria-expanded', 'true')
    await project.tap()
    await expect(project).toHaveAttribute('aria-expanded', 'false')
    await project.tap()
    await expect(panel).toBeVisible()

    await tabs.getByRole('button', { name: '显示', exact: true }).tap()
    await panel.getByRole('button', { name: '活跃', exact: true }).tap()
    await expect(panel.getByText('匹配 2 条会话')).toBeVisible()
    await panel.getByRole('button', { name: '工作中', exact: true }).tap()
    await expect(panel.getByText('匹配 1 条会话')).toBeVisible()
    await trigger.tap()
    await expect(panel).toHaveCount(0)
    await expect(trigger).toHaveAttribute('data-active', 'true')
    await trigger.tap()
    await expect(search).toHaveValue('HAPI')
    await expect(panel.getByRole('button', { name: '工作中', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.getByText('匹配 1 条会话')).toBeVisible()
    await panel.getByRole('button', { name: '归档', exact: true }).tap()
    await expect(panel.getByText('匹配 0 条会话')).toBeVisible()
    const emptyResults = (await scroller.boundingBox())!
    await page.touchscreen.tap(emptyResults.x + emptyResults.width / 2, emptyResults.y + emptyResults.height - 24)
    await expect(panel).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await trigger.tap()
    await expect(search).toHaveValue('HAPI')
    await expect(panel.getByRole('button', { name: '归档', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.getByRole('button', { name: '工作中', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await panel.getByRole('button', { name: '工作中', exact: true }).tap()
    await expect(panel.getByText('匹配 2 条会话')).toBeVisible()
    await tabs.getByRole('button', { name: '排序', exact: true }).tap()
    const matchingRows = scroller.getByRole('button', { name: /HAPI (回归|部署)记录/ })
    await panel.getByRole('button', { name: '最后消息', exact: true }).tap()
    await expect(matchingRows).toHaveText([/HAPI 回归记录/, /HAPI 部署记录/])
    await panel.getByRole('button', { name: '创建时间', exact: true }).tap()
    await expect(matchingRows).toHaveText([/HAPI 部署记录/, /HAPI 回归记录/])
    await panel.getByRole('button', { name: '恢复默认', exact: true }).tap()
    await expect(panel.getByText('匹配 5 条会话')).toBeVisible()
    await expect(search).toHaveValue('HAPI')
})

test('settings restores scroll and the dock belongs only to the list', async ({ page }) => {
    await openList(page)
    const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
    const scrollTop = await scroller.evaluate(el => {
        el.scrollTop = el.scrollHeight
        return el.scrollTop
    })
    expect(scrollTop).toBeGreaterThan(20)
    await dock(page).getByRole('button', { name: '设置' }).tap()
    await expect(page).toHaveURL(/\/settings$/)
    await expect(dock(page)).toHaveCount(0)
    await page.getByRole('button', { name: '返回', exact: true }).tap()
    await expect(page).toHaveURL(/\/sessions$/)
    await expect.poll(async () => Math.abs((await scroller.evaluate(el => el.scrollTop)) - scrollTop)).toBeLessThan(2)
    for (const [name, path] of [['浏览', '/browse'], ['创建项目', '/sessions/new']]) {
        await dock(page).getByRole('button', { name }).tap()
        await expect.poll(() => new URL(page.url()).pathname).toBe(path)
        await expect(dock(page)).toHaveCount(0)
        await page.goBack()
    }
    await scroller.evaluate(el => { el.scrollTop = 0 })
    await page.getByRole('button', { name: /调整手机底部操作栏/ }).first().tap()
    await expect(page).toHaveURL(/\/sessions\/chat-0$/)
    await expect(dock(page)).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: /输入想让智能体/ })).toBeInViewport()
})

test('keeps PWA search responsive with a large list after returning from each dock page', async ({ page }) => {
    const archivedPerProject = 75
    await openList(page, { archivedPerProject })
    await page.addStyleTag({ content: 'html { --route-safe-area-top: 92px !important; }' })
    const trigger = findButton(page)
    const panel = findPanel(page)
    const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
    const rows = scroller.locator('.session-list-item')
    const browse = dock(page).getByRole('button', { name: '浏览', exact: true })
    const archived = panel.getByRole('button', { name: '归档', exact: true })
    const foldedProject = scroller.locator('[data-session-scroll-anchor]').filter({
        has: page.getByRole('button', { name: /数据报告/ })
    })
    const dismissInTopBlank = async () => {
        // Below the simulated status bar, just above the scrollable list.
        const bounds = (await scroller.boundingBox())!
        await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y - 24)
        await expect(panel).toHaveCount(0)
        await expect(trigger).toHaveAttribute('aria-expanded', 'false')
    }

    await expect(foldedProject.locator('.collapsible-panel')).toHaveCount(1)
    for (const [label, path] of [
        ['创建项目', '/sessions/new'],
        ['浏览', '/browse'],
        ['设置', '/settings']
    ]) {
        await trigger.tap()
        await expect(panel.getByRole('searchbox')).toBeVisible()
        await dock(page).getByRole('button', { name: label, exact: true }).tap()
        await expect.poll(() => new URL(page.url()).pathname).toBe(path)
        await page.getByRole('button', { name: '返回', exact: true }).tap()
        await expect(page).toHaveURL(/\/sessions$/)
        await trigger.tap()
        await dismissInTopBlank()
        await expect(foldedProject.locator('.collapsible-panel')).toHaveCount(1)
    }

    await trigger.tap()
    const initialRows = await rows.count()
    await archived.evaluate(button => {
        const observer = new MutationObserver(() => {
            if (button.getAttribute('aria-pressed') !== 'true') return
            observer.disconnect()
            button.setAttribute('data-test-rows-at-selection', String(document.querySelectorAll('.session-list-item').length))
        })
        observer.observe(button, { attributes: true, attributeFilter: ['aria-pressed'] })
    })
    await archived.tap()
    await expect(archived).toHaveAttribute('data-test-rows-at-selection', String(initialRows))
    await expect(panel.getByText(`匹配 ${projects.length * (archivedPerProject + 1) - 2} 条会话`)).toBeVisible()
    await expect(rows.first()).toBeVisible()

    const scrollTop = await scroller.evaluate(async element => {
        // Scroll after the filter's project expand animations settle.
        await Promise.allSettled(element.getAnimations({ subtree: true }).map(animation => animation.finished))
        element.scrollTop = 340
        await new Promise(resolve => requestAnimationFrame(resolve))
        return element.scrollTop
    })
    await browse.tap()
    await expect(page).toHaveURL(/\/browse$/)
    await page.getByRole('button', { name: '返回', exact: true }).tap()
    await expect(page).toHaveURL(/\/sessions$/)
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBe(scrollTop)
    await trigger.tap()
    await expect(archived).toHaveAttribute('aria-pressed', 'true')
    await dismissInTopBlank()
})

test('two destination taps while search is closing create only the first history entry', async ({ page }) => {
    await openList(page)
    await findButton(page).tap()
    await expect(findPanel(page)).toBeVisible()
    const previousLength = await page.evaluate(() => history.length)
    await dock(page).evaluate(element => {
        element.querySelector<HTMLButtonElement>('button[aria-label="浏览"]')!.click()
        element.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!.click()
    })
    await expect(page).toHaveURL(/\/browse$/)
    expect(await page.evaluate(() => history.length)).toBe(previousLength + 1)
    await page.goBack()
    await expect(page).toHaveURL(/\/sessions$/)
})

for (const [label, pathname] of [['创建项目', '/sessions/new'], ['浏览', '/browse'], ['设置', '/settings']]) {
    test(`paints the closed search panel before recording the history entry for ${label}`, async ({ page }) => {
        await openList(page)
        await findButton(page).tap()
        await expect(findPanel(page)).toBeVisible()
        await page.evaluate(() => {
            // WebKit snapshots the outgoing list when pushState records its destination.
            let paintedClosed = false
            let frame = requestAnimationFrame(function observeList() {
                paintedClosed = location.pathname === '/sessions' && !document.querySelector('.session-dock-search-panel')
                frame = requestAnimationFrame(observeList)
            })
            const push = history.pushState
            history.pushState = function (...args) {
                document.documentElement.dataset.closedBeforePush = String(paintedClosed && !document.querySelector('.session-dock-search-panel'))
                cancelAnimationFrame(frame)
                history.pushState = push
                return push.apply(this, args)
            }
        })
        await dock(page).getByRole('button', { name: label, exact: true }).tap()
        await expect.poll(() => new URL(page.url()).pathname).toBe(pathname)
        expect(await page.locator('html').getAttribute('data-closed-before-push')).toBe('true')
    })

    test(`returns from ${label} directly to the existing filtered PWA rows`, async ({ page }) => {
        await openList(page, { archivedPerProject: 75 })
        const panel = findPanel(page)
        const trigger = findButton(page)
        await trigger.tap()
        await panel.getByRole('button', { name: '归档', exact: true }).tap()
        await panel.getByRole('searchbox').fill('HAPI')
        await expect(panel.getByText('匹配 75 条会话')).toBeVisible()
        const row = page.locator('[data-scroll-restoration-id="session-list"] .session-list-item').first()
        await expect(row).toBeVisible()
        const original = await row.elementHandle()
        await dock(page).getByRole('button', { name: label, exact: true }).tap()
        await expect.poll(() => new URL(page.url()).pathname).toBe(pathname)
        await expect(dock(page)).toHaveCount(0)

        // Age the list past its five-second stale time while the destination is open.
        await page.clock.setFixedTime(new Date(Date.now() + 60_000))
        let listRequests = 0
        await page.route('**/api/sessions', route => { listRequests++; return route.abort() })
        await page.getByRole('button', { name: '返回', exact: true }).tap()
        await trigger.tap()
        await expect(panel.getByRole('searchbox')).toHaveValue('HAPI')
        expect(await row.evaluate((current, previous) => current === previous, original!)).toBe(true)
        await expect(panel.getByRole('button', { name: '归档', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await dock(page).getByRole('button', { name: label, exact: true }).tap()
        await expect.poll(() => new URL(page.url()).pathname).toBe(pathname)
        await page.goBack()
        await trigger.tap()
        await expect(panel.getByRole('searchbox')).toHaveValue('HAPI')
        expect(await row.evaluate((current, previous) => current === previous, original!)).toBe(true)
        expect(listRequests).toBe(0)
        await original?.dispose()
    })
}

test('applies live session changes while the phone list is behind Settings', async ({ page }) => {
    let deliver!: (body: string) => void
    const eventStream = new Promise<string>(resolve => { deliver = resolve })
    await openList(page, { eventStream })
    const row = page.locator('.session-list-item').filter({ hasText: '调整手机底部操作栏' })
    await expect(row).toBeVisible()
    await findButton(page).tap()
    await dock(page).getByRole('button', { name: '设置' }).tap()
    await expect(page).toHaveURL(/\/settings$/)
    await expect(row).toHaveCount(1)
    deliver('data: ' + JSON.stringify({ type: 'session-removed', sessionId: 'chat-0' }) + '\n\n')
    await expect(row).toHaveCount(0)
    await page.getByRole('button', { name: '返回', exact: true }).tap()
    await expect(dock(page)).toBeVisible()
    await expect(row).toHaveCount(0)

    // Entering Settings in a fresh document must not mount a hidden session list.
    await page.goto('/settings')
    await expect(page.getByRole('button', { name: '返回', exact: true })).toBeVisible()
    await expect(page.locator('[data-device-id]')).toHaveCount(0)
})

test('an empty list with no authorized roots still offers project creation and settings', async ({ page }) => {
    await openList(page, { roots: false, empty: true })
    const actions = dock(page)
    await expect(actions.getByRole('button', { name: '浏览' })).toHaveCount(0)
    await findButton(page).tap()
    await expect(findPanel(page).getByRole('searchbox')).toBeVisible()
    await expect(findPanel(page).getByText('匹配 0 条会话')).toBeVisible()
    await expect(actions.getByRole('button', { name: '设置' })).toBeEnabled()
    await actions.getByRole('button', { name: '创建项目' }).tap()
    await expect(page).toHaveURL(/\/sessions\/new\?mode=project$/)
})

test('a regular phone browser keeps the top toolbar and install prompt', async ({ page }) => {
    await openList(page, { displayMode: 'browser' })
    const toolbar = page.getByTestId('session-list-header-row')
    await expect(toolbar).toBeVisible()
    await expect(toolbar.getByRole('button', { name: '排序与筛选', exact: true })).toBeVisible()
    await expect(toolbar.getByRole('button', { name: '设置', exact: true })).toBeVisible()
    await expect(page.locator('.session-list-pwa-top')).toHaveCount(0)
    await expect(dock(page)).toHaveCount(0)
    await expect(page.locator('html')).toHaveCSS('overflow-y', 'auto')
    await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })))
    const installButton = page.getByRole('button', { name: '安装', exact: true })
    await expect(installButton).toBeVisible()
    await toolbar.getByRole('button', { name: '新建会话', exact: true }).tap()
    await expect(page).toHaveURL(/\/sessions\/new$/)
    await expect(page.getByText('新建项目会话', { exact: true })).toBeVisible()
    await page.goBack()
    await toolbar.getByRole('button', { name: '设置', exact: true }).tap()
    await expect(page).toHaveURL(/\/settings$/)

    await page.addInitScript(() => Object.defineProperty(window.navigator, 'standalone', { value: true }))
    await page.goto('/sessions')
    await expect(dock(page).getByRole('button', { name: '设置' })).toBeVisible()
    await expect(toolbar).toHaveCount(0)
    await expect(installButton).toBeHidden()
})

test('the project row plus uses its existing directory', async ({ page }) => {
    await openList(page)
    await page.route('**/mac/agent-availability', route => route.fulfill({ json: { agents: [{ agent: 'codex', available: true }] } }))
    await page.route('**/mac/paths/exists', route => route.fulfill({ json: { exists: { '/projects/HAPI': true } } }))
    await page.route('**/mac/spawn', route => route.fulfill({ json: { type: 'success', sessionId: 'chat-0' } }))
    const spawn = page.waitForRequest(request => request.url().endsWith('/mac/spawn'))
    await page.getByRole('button', { name: /HAPI 在此目录新建会话/ }).getByRole('button', { name: '在此目录新建会话', exact: true }).tap()
    expect((await spawn).postDataJSON()).toMatchObject({ directory: '/projects/HAPI', agent: 'codex' })
    await expect(page).toHaveURL(/\/sessions\/chat-0$/)
    await expect(dock(page)).toHaveCount(0)
})

test('the dock creates the first session on the selected machine after confirming a new directory', async ({ page }) => {
    await openList(page, { multipleMachines: true })
    const directory = windowsRoot + '\\新建项目'
    let spawns = 0
    await page.route('**/api/machines/win/agent-availability', route => route.fulfill({ json: { agents: [{ agent: 'codex', available: true }] } }))
    await page.route('**/api/machines/win/paths/exists', route => route.fulfill({ json: { exists: { [directory]: false } } }))
    await page.route('**/api/machines/win/spawn', route => {
        spawns++
        return route.fulfill({ json: { type: 'success', sessionId: 'win-idle' } })
    })
    await dock(page).getByRole('button', { name: '创建项目' }).tap()
    await expect(page).toHaveURL(/\/sessions\/new\?mode=project$/)
    await expect(page.getByText('创建项目', { exact: true })).toBeVisible()
    const machine = page.getByRole('combobox').filter({ has: page.locator('option[value="win"]') })
    await machine.selectOption('win')
    await page.getByRole('textbox', { name: '目录', exact: true }).fill(directory)
    await page.getByRole('button', { name: '创建', exact: true }).tap()
    await expect(page.getByText('目录不存在。再次点击按钮将自动新建该目录。')).toBeVisible()
    expect(spawns).toBe(0)
    const spawn = page.waitForRequest(request => request.url().endsWith('/machines/win/spawn'))
    await page.getByRole('button', { name: '创建并新建目录', exact: true }).tap()
    expect((await spawn).postDataJSON()).toMatchObject({ directory, agent: 'codex', sessionType: 'simple' })
    await expect(page).toHaveURL(/\/sessions\/win-idle$/)
    expect(spawns).toBe(1)
})
