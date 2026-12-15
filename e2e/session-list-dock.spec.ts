import { expect, test, type Locator, type Page } from '@playwright/test'

test.use({ hasTouch: true, isMobile: true, serviceWorkers: 'block' })

const projects = ['HAPI', '工作台', '开发文档', '移动客户端', 'InfoHub', '账本', '数据报告', '工具箱', '试验项目', '网站', '归档', '服务监控', '内部文档', '工作记录', '运维脚本']
const dock = (page: Page) => page.getByRole('group', { name: '会话列表操作' })
const findPanel = (page: Page) => page.getByRole('region', { name: '搜索与筛选' })
const findButton = (page: Page) => dock(page).getByTestId('session-list-view-button')
const windowsRoot = 'D:\\Projects'
const windowsProject = windowsRoot + '\\HAPI'

async function expectRedBackdrop(control: Locator) {
    await expect.poll(() => control.evaluate(host => {
        const canvas = host.querySelector('canvas')!
        const lens = host.getBoundingClientRect()
        const bounds = canvas.getBoundingClientRect()
        const x = (lens.left + lens.width / 2 - bounds.left) * canvas.width / bounds.width
        const y = (lens.top + lens.height / 2 - bounds.top) * canvas.height / bounds.height
        const [red, green] = canvas.getContext('2d')!.getImageData(x, y, 1, 1).data
        return red - green
    })).toBeGreaterThan(40)
}

async function openList(page: Page, options: {
    width?: number
    roots?: boolean
    empty?: boolean
    multipleMachines?: boolean
    archivedPerProject?: number
    layout?: 'default' | 'projects'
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
    await page.addInitScript(({ displayMode, layout }) => {
        localStorage.setItem('hapi_access_token::' + location.origin, 'fixture')
        localStorage.setItem('hapi-lang', 'zh-CN')
        const layoutKey = JSON.stringify([location.origin, 'fixture']) + ':hapi-session-list-layout'
        if (layout === 'projects' && !localStorage.getItem(layoutKey)) {
            localStorage.setItem(layoutKey, 'projects')
        }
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
    }, { displayMode: options.displayMode ?? 'ios', layout: options.layout ?? 'projects' })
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
    await expect(page.locator('.session-list')).toBeVisible()
    if (options.layout !== 'default') await expect(page.locator('[data-device-id="mac"]')).toBeVisible()
}

async function expectListScrollbar(page: Page, side: 'left' | 'right') {
    const viewport = page.locator('.session-list-viewport')
    const list = viewport.locator('.app-scroll-y')
    await expect(list).toHaveCSS('direction', side === 'right' ? 'ltr' : 'rtl')
    await expect(list.locator(':scope > div').first()).toHaveCSS('direction', 'ltr')
    await expect(page.locator('.session-list-scrollbar-offset')).toHaveCSS('padding-' + side, '8px')
    const track = viewport.locator('.transient-scrollbar-fallback')
    await expect(track).toHaveCount(1)
    await expect(track).toHaveCSS(side, '0px')
}

for (const displayMode of ['ios', 'standalone'] as const) {
    test(`phone PWA scrollbar follows the right edge in ${displayMode} mode`, async ({ page }) => {
        await openList(page, { displayMode })
        await expectListScrollbar(page, 'right')
        const viewport = page.locator('.session-list-viewport')
        const list = viewport.locator('.app-scroll-y')
        const thumb = viewport.locator('.transient-scrollbar-fallback-thumb')
        await expect(thumb).toBeVisible()
        await list.evaluate(el => { el.scrollTop = 200 })
        await expect.poll(() => thumb.evaluate(el => {
            const bounds = el.getBoundingClientRect()
            const host = el.closest('.session-list-viewport')!.getBoundingClientRect()
            return bounds.top > host.top && Math.abs(host.right - bounds.right) < 8
        })).toBe(true)
        await page.setViewportSize({ width: 920, height: 700 })
        await expectListScrollbar(page, 'left')
        await page.setViewportSize({ width: 919, height: 700 })
        await expectListScrollbar(page, 'right')
    })
}

test.describe('desktop session list', () => {
    test.use({ hasTouch: false, isMobile: false })
    test('desktop PWA scrollbar stays left even in a narrow window', async ({ page }) => {
        await openList(page, { displayMode: 'standalone', width: 1280 })
        await expectListScrollbar(page, 'left')
        await page.setViewportSize({ width: 480, height: 700 })
        await expectListScrollbar(page, 'left')
    })
})

test('standalone chat keeps the composer clear of the home indicator and keyboard', async ({ page, browserName }) => {
    // Reproduce the iPhone standalone path even on the desktop Chrome test runner.
    await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'
    }))
    const inset = browserName === 'chromium' ? 34 : 0
    if (inset) {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Emulation.setSafeAreaInsetsOverride', {
            insets: { top: 59, bottom: inset, left: 0, right: 0 },
        })
    }
    await openList(page, { layout: 'default', width: 393 })
    await page.locator('[data-session-row-id="chat-0"] .session-list-item').first().tap()
    const card = page.getByTestId('composer-card')
    const gap = () => card.evaluate(el => (window.visualViewport?.height ?? innerHeight) - el.getBoundingClientRect().bottom)
    await expect(card).toBeVisible()
    await expect.poll(gap).toBeCloseTo(Math.max(12, inset), 0)
    const input = page.getByRole('textbox', { name: /输入消息/ })
    await input.tap()
    await page.evaluate(() => {
        const viewport = window.visualViewport!
        Object.defineProperty(viewport, 'height', { configurable: true, value: 400 })
        viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(gap).toBeCloseTo(12, 0)
    await input.blur()
    await page.evaluate(() => {
        const viewport = window.visualViewport!
        Reflect.deleteProperty(viewport, 'height')
        viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(gap).toBeCloseTo(Math.max(12, inset), 0)
})

test('messages scroll behind the floating composer and clear it at the end of the thread', async ({ page }) => {
    await openList(page, { layout: 'default', width: 393 })
    const now = Date.now()
    const messages = Array.from({ length: 24 }, (_, index) => ({
        id: 'float-' + index, seq: index + 1, createdAt: now + index, invokedAt: now + index,
        content: { role: 'user', content: { type: 'text', text: '会话消息 ' + index } },
    }))
    await page.route('**/sessions/chat-0/messages*', route => route.fulfill({ json: {
        messages, page: { direction: 'latest', limit: 50, epoch: 0, hasMore: false },
    } }))
    await page.locator('[data-session-row-id="chat-0"] .session-list-item').first().tap()
    const viewport = page.locator('.chat-scroll-y')
    const card = page.getByTestId('composer-card')
    const last = page.getByText('会话消息 23', { exact: true })
    await expect(last).toBeVisible()
    const expectTail = async () => {
        await expect.poll(async () => {
            const tail = (await last.boundingBox())!
            const shell = (await page.getByTestId('composer-shell').boundingBox())!
            return tail.y >= 0 && tail.y + tail.height <= shell.y
        }).toBe(true)
    }
    await expectTail()
    const initial = (await card.boundingBox())!
    const input = page.getByRole('textbox', { name: /输入消息/ })
    await input.fill('一行\n两行\n三行')
    await expect.poll(async () => (await card.boundingBox())!.height).toBeGreaterThan(initial.height)
    await expectTail()
    await input.fill('')
    await input.blur()
    await expect.poll(async () => (await card.boundingBox())!.height).toBeCloseTo(initial.height, 0)
    await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2)
    await viewport.evaluate(el => {
        el.style.backgroundColor = 'red'
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -240 }))
        el.scrollTop -= 240
    })
    await expect.poll(() => viewport.evaluate(el => {
        const composer = document.querySelector('[data-testid="composer-card"]')!
        const bounds = composer.getBoundingClientRect()
        const y = bounds.top + bounds.height / 2
        return el.getBoundingClientRect().bottom >= bounds.bottom
            && el.contains(document.elementFromPoint(4, y))
            && composer.contains(document.elementFromPoint(bounds.left + 20, y))
            && Array.from(el.querySelectorAll('.happy-thread-messages > *')).some(row => {
                const rect = row.getBoundingClientRect()
                return rect.bottom > bounds.top && rect.top < bounds.bottom
            })
    })).toBe(true)
    // Verify the lens actually samples the overflowing scrollport, not the empty space beneath its parent.
    if (await page.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2')))) {
        await expect(card).toHaveAttribute('data-glass-ready', '')
        await expectRedBackdrop(card)
    }
    await viewport.evaluate(el => {
        el.style.removeProperty('background-color')
        el.scrollTop = el.scrollHeight
    })
    await expectTail()
})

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
    await expect(topEdge).toHaveCSS('background-color', 'rgb(8, 9, 10)')
    await expect(page.locator('.session-dock-frame')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(actions).toHaveAttribute('data-glass-host', '')
    if (await page.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2')))) {
        await expect(actions).toHaveAttribute('data-glass-ready', '')
        await expect(actions).toHaveAttribute('data-glass-tone', 'dark')
    }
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

test('the PWA dock follows the active page background and accent without WebGL', async ({ page }) => {
    await page.addInitScript(() => {
        const getContext = HTMLCanvasElement.prototype.getContext
        HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...options: unknown[]) {
            return type.startsWith('webgl') ? null : Reflect.apply(getContext, this, [type, ...options])
        } as typeof getContext
    })
    await page.emulateMedia({ colorScheme: 'light' })
    await openList(page)
    const frame = page.locator('.session-dock-frame')
    const actions = dock(page)
    const selectedIcon = findButton(page).locator('.session-dock-glyph')
    const selectedLabel = findButton(page).locator('.session-dock-label')
    const pill = actions.locator('.session-dock-selection-pill')
    const create = actions.getByRole('button', { name: '创建项目' })
    const transparent = 'rgba(0, 0, 0, 0)'
    const color = (value: string) => page.evaluate(value => {
        const sample = document.createElement('span')
        sample.style.backgroundColor = value
        document.body.append(sample)
        const computed = getComputedStyle(sample).backgroundColor
        sample.remove()
        return computed
    }, value)
    const tint = (background: string, foreground: string) =>
        color(`color-mix(in srgb, color-mix(in srgb, ${foreground}, ${background}) 72%, transparent)`)
    await expect(frame).toHaveCSS('background-color', transparent)
    await expect(actions).toHaveCSS('background-color', await tint('#fbfbfc', '#0b0b0c 8%'))
    await expect(pill).toHaveCSS('background-color', await color('color-mix(in srgb, white 86%, transparent)'))
    await expect(selectedLabel).toHaveCSS('color', 'rgb(27, 91, 204)')
    await expect(selectedIcon).toHaveCSS('color', 'rgb(50, 145, 255)')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(frame).toHaveCSS('background-color', transparent)
    await expect(actions).toHaveCSS('background-color', await tint('#08090a', '#f4f4f5 15%'))
    await expect(pill).toHaveCSS('background-color', await color('color-mix(in srgb, #08090a 74%, transparent)'))
    await expect(selectedLabel).toHaveCSS('color', 'rgb(50, 145, 255)')

    await page.evaluate(() => {
        document.documentElement.style.setProperty('--app-bg', '#162533')
        document.documentElement.style.setProperty('--app-accent', '#58a6cf')
    })
    await expect(frame).toHaveCSS('background-color', transparent)
    await expect(actions).toHaveCSS('background-color', await tint('#162533', '#f4f4f5 15%'))
    await expect(pill).toHaveCSS('background-color', await color('color-mix(in srgb, #162533 74%, transparent)'))
    await expect(selectedLabel).toHaveCSS('color', 'rgb(88, 166, 207)')
    await expect(selectedIcon).toHaveCSS('color', 'rgb(88, 166, 207)')
    await expect(create).toHaveCSS('background-color', transparent)
    await expect(create.locator('.session-dock-glyph')).not.toHaveCSS('color', 'rgb(88, 166, 207)')
    await findButton(page).tap()
    await expect(findPanel(page)).toBeVisible()
})

test('single-choice filters and project type match the dock without changing independent filters', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await openList(page, { layout: 'default', multipleMachines: true })
    const selection = dock(page).locator('.session-dock-selection-pill')
    const [fill, shadow] = await selection.evaluate(el => {
        const style = getComputedStyle(el)
        return [style.backgroundColor, style.boxShadow]
    })
    const checkSelection = async (group: Locator, selected: Locator) => {
        const pill = group.locator('.app-glass-selection')
        await expect(pill).toHaveCSS('background-color', fill)
        await expect(pill).toHaveCSS('box-shadow', shadow)
        await expect(selected).toHaveCSS('color', 'rgb(50, 145, 255)')
        await expect(pill).toHaveCSS('opacity', '1')
        const box = (await pill.boundingBox())!
        const target = (await selected.boundingBox())!
        expect(Math.abs(box.x - target.x)).toBeLessThan(1)
        expect(Math.abs(box.width - target.width)).toBeLessThan(1)
    }

    await findButton(page).tap()
    const categories = findPanel(page).getByRole('radiogroup', { name: '筛选' })
    const hosts = categories.getByRole('radio', { name: '主机' })
    await hosts.tap()
    await checkSelection(categories, hosts)
    await expect(findPanel(page).getByRole('button', { name: '全部主机' })).not.toHaveCSS('background-color', fill)

    await dock(page).getByRole('button', { name: '创建项目' }).tap()
    const type = page.locator('.project-type')
    const worktree = type.getByText('工作树', { exact: true })
    await worktree.tap()
    await expect(type.getByRole('radio', { name: '工作树' })).toBeChecked()
    await checkSelection(type, worktree)
})

test('the phone defaults to recent sessions and keeps the project layout selectable', async ({ page }) => {
    await openList(page, { layout: 'default' })
    await expect(page.getByRole('heading', { name: '最近会话', exact: true })).toBeVisible()
    const recent = page.locator('.session-list-recent [data-session-row-id]')
    await expect(recent.first()).toHaveAttribute('data-session-row-id', 'chat-0')
    await expect(recent.first()).toContainText('HAPI · Mac')
    await expect(page.locator('[data-device-id]')).toHaveCount(0)

    await findButton(page).tap()
    await findPanel(page).getByRole('radio', { name: '排序' }).tap()
    await findPanel(page).getByRole('button', { name: '按项目' }).tap()
    await expect(page.locator('[data-device-id="mac"]')).toBeVisible()
})

test('recent project identity and removable filters survive closing search', async ({ page }) => {
    await openList(page, { layout: 'default', multipleMachines: true })
    const recent = page.locator('.session-list-recent')
    const running = recent.locator('[data-session-row-id="win-running"]')
    const mac = recent.locator('[data-session-row-id="chat-0"]')
    await expect(running.locator('.recent-activity-ring')).toBeVisible()
    await expect(mac.locator('.recent-project-initial')).toHaveText('H')
    await expect(mac.locator('.recent-agent-badge')).toBeVisible()
    const hue = (row: typeof mac) => row.locator('.recent-session-avatar')
        .evaluate(node => getComputedStyle(node).getPropertyValue('--recent-project-hue'))
    expect(await hue(mac)).toBe(await hue(running))

    const panel = findPanel(page)
    const filters = page.getByRole('group', { name: '当前筛选' })
    await findButton(page).tap()
    await panel.getByRole('searchbox').fill('HAPI')
    await panel.getByRole('button', { name: '工作中', exact: true }).tap()
    await findButton(page).tap()
    await expect(filters.getByRole('button')).toHaveCount(2)
    await expect(mac).toHaveCount(0)
    await filters.getByRole('button', { name: '移除筛选条件 工作中' }).tap()
    await expect(mac).toBeVisible()
    await expect(filters.getByRole('button')).toHaveCount(1)
    await findButton(page).tap()
    await panel.getByRole('searchbox').fill('no-such-project')
    await findButton(page).tap()
    await page.getByRole('button', { name: '清除筛选', exact: true }).tap()
    await expect(filters).toHaveCount(0)
    await expect(mac).toBeVisible()
    await expect(running).toBeVisible()
})

test('activity view switches with one tap and remembers the choice', async ({ page }) => {
    const archivedPerProject = 10
    await openList(page, { layout: 'default', multipleMachines: true, archivedPerProject })
    const activity = page.getByRole('button', { name: '活动视图' })
    const mac = page.locator('[data-activity-machine-id="mac"]')
    const windows = page.locator('[data-activity-machine-id="win"]')
    await expect(mac).toHaveCount(0)
    await expect(activity).toHaveAttribute('aria-pressed', 'false')
    await activity.tap()
    await expect(activity).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(mac).toBeVisible()
    await expect(windows).toBeVisible()
    const macToggle = mac.getByRole('button').first()
    const macProject = mac.locator('[data-activity-project="/projects/HAPI"]')
    const windowsProjectRow = windows.locator('[data-activity-project]')
    const windowsToggle = windowsProjectRow.getByRole('button').first()
    const macCount = projects.length * (1 + archivedPerProject)
    await expect(macToggle).toContainText(`${projects.length} 个项目 · ${macCount} 条会话`)
    await expect(mac.locator('[data-activity-project]')).toHaveCount(projects.length)
    await expect(macProject.getByRole('button').first()).toHaveAttribute('aria-expanded', 'true')
    await expect(macProject.locator('.activity-project-header .activity-project-icon')).toBeVisible()
    await expect(macProject.locator('[data-session-row-id="chat-0"]')).toBeVisible()
    await expect(windows.getByRole('button').first()).toContainText('1 个项目 · 4 条会话')
    await expect(windowsProjectRow).toHaveAttribute('data-activity-project', windowsProject)
    await expect(windowsToggle).toHaveAttribute('aria-expanded', 'false')
    await macToggle.tap()
    await expect(macProject).toBeHidden()
    await windowsToggle.tap()
    await expect(windowsProjectRow.locator('[data-session-row-id="win-idle"]')).toBeVisible()
    await expect(page).toHaveURL(/\/sessions$/)

    await dock(page).getByRole('button', { name: '设置' }).tap()
    await findButton(page).tap()
    await expect(windows).toBeVisible()
    await expect(findPanel(page)).toHaveCount(0)
    await page.reload()
    await expect(windows).toBeVisible()
    await expect(activity).toHaveAttribute('aria-pressed', 'true')
    await expect(macToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(windowsToggle).toHaveAttribute('aria-expanded', 'true')
    await activity.tap()
    await expect(activity).toHaveAttribute('aria-pressed', 'false')
    await expect(mac).toHaveCount(0)
    await expect(page.locator('.session-list-recent [data-session-row-id="chat-0"]')).toBeVisible()
})

test('activity search temporarily opens matching machines and projects and restores both folds', async ({ page }) => {
    await openList(page, { width: 320, layout: 'default', multipleMachines: true })
    const activity = page.getByRole('button', { name: '活动视图' })
    const mac = page.locator('[data-activity-machine-id="mac"]')
    const windows = page.locator('[data-activity-machine-id="win"]')
    const macToggle = mac.getByRole('button').first()
    const hapi = mac.locator('[data-activity-project="/projects/HAPI"]')
    const hapiToggle = hapi.getByRole('button').first()
    const winToggle = windows.locator('[data-activity-project]').getByRole('button').first()
    await activity.tap()
    await hapiToggle.tap()
    await expect(hapiToggle).toHaveAttribute('aria-expanded', 'false')
    await macToggle.tap()
    await expect(macToggle).toHaveAttribute('aria-expanded', 'false')

    await findButton(page).tap()
    const panel = findPanel(page)
    const search = panel.getByRole('searchbox')
    await search.fill('HAPI')
    await expect(panel.locator('output.session-dock-match-count')).toHaveText('匹配 5 条会话')
    await expect(macToggle).toContainText('1 个项目 · 1 条会话')
    await expect(hapi.locator('[data-session-row-id="chat-0"]')).toBeVisible()
    await expect(windows.locator('[data-session-row-id]')).toHaveCount(4)
    await expect(winToggle).toHaveAttribute('aria-expanded', 'true')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

    await search.fill('')
    await findButton(page).tap()
    await expect(macToggle).toHaveAttribute('aria-expanded', 'false')
    await expect(winToggle).toHaveAttribute('aria-expanded', 'false')
    await macToggle.tap()
    await expect(hapiToggle).toHaveAttribute('aria-expanded', 'false')
    await activity.tap()
    await expect(mac).toHaveCount(0)
    await activity.tap()
    await expect(hapiToggle).toHaveAttribute('aria-expanded', 'false')
})

test('the activity project plus starts a session on the correct host for duplicate project names', async ({ page }) => {
    await openList(page, { layout: 'default', multipleMachines: true })
    await page.route('**/win/agent-availability', route => route.fulfill({ json: { agents: [{ agent: 'codex', available: true }] } }))
    await page.route('**/win/paths/exists', route => route.fulfill({ json: { exists: { [windowsProject]: true } } }))
    await page.route('**/win/spawn', route => route.fulfill({ json: { type: 'success', sessionId: 'win-idle' } }))
    await page.getByRole('button', { name: '活动视图' }).tap()
    await page.locator('[data-activity-machine-id="mac"]').getByRole('button').first().tap()
    const project = page.locator('[data-activity-machine-id="win"] [data-activity-project]')
    await expect(project.getByRole('button').first()).toHaveAttribute('aria-expanded', 'false')
    const spawn = page.waitForRequest(request => request.url().endsWith('/win/spawn'))
    await project.getByRole('button', { name: '在此目录新建会话', exact: true }).tap()
    expect((await spawn).postDataJSON()).toMatchObject({ directory: windowsProject, agent: 'codex' })
    await expect(page).toHaveURL(/\/sessions\/win-idle$/)
    await expect(dock(page)).toHaveCount(0)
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

for (const width of [320, 393, 430, 919, 1280]) {
    test('keeps accessible actions above the last scrolling row at ' + width + 'px', async ({ page }) => {
        await openList(page, { width })
        const actions = dock(page)
        await expect(actions.getByRole('button')).toHaveText(['会话', '创建项目', '浏览', '设置'])
        await expect(actions).toHaveCSS('height', '64px')
        const bounds = (await actions.boundingBox())!
        expect(bounds.x).toBeGreaterThanOrEqual(14)
        expect(width - bounds.x - bounds.width).toBeGreaterThanOrEqual(14)
        await expect(page.getByTestId('session-list-header-row')).toHaveCount(0)
        const buttons = await actions.getByRole('button').evaluateAll(nodes => nodes.map(node => {
            const { width, height } = node.getBoundingClientRect()
            return { width, height }
        }))
        expect(buttons.every(button => button.width >= 44 && button.height >= 44)).toBe(true)
        expect(buttons.every(button => Math.abs(button.width - buttons[0].width) < 1)).toBe(true)
        const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
        await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
        const lastRow = scroller.locator('[data-device-id] button').last()
        await expect(lastRow).toBeInViewport({ ratio: 1 })
        expect((await lastRow.boundingBox())!.y + (await lastRow.boundingBox())!.height).toBeLessThanOrEqual((await actions.boundingBox())!.y)
        await page.setViewportSize({ width: 920, height: 700 })
        await expect(actions).toBeVisible()
        await expect(page.getByTestId('session-list-header-row')).toHaveCount(0)
    })
}

test('wide PWA rows remain visible and clickable beside the floating dock', async ({ page }) => {
    await openList(page, { width: 1280, layout: 'default', archivedPerProject: 3 })
    const heading = page.locator('.session-list-heading')
    await expect.poll(() => heading.evaluate(element => {
        const bounds = element.getBoundingClientRect()
        return Math.abs(bounds.left + bounds.right - window.innerWidth)
    })).toBeLessThan(1)
    const row = page.locator('[data-session-row-id="chat-10"]')
    const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
    const actions = dock(page)
    const bounds = (await actions.boundingBox())!
    const y = bounds.y + bounds.height / 2
    await row.evaluate((element, y) => {
        const list = element.closest('[data-scroll-restoration-id="session-list"]')!
        const rowBounds = element.getBoundingClientRect()
        list.scrollTop += rowBounds.top + rowBounds.height / 2 - y
    }, y)
    await expect.poll(async () => {
        const rowBounds = (await row.boundingBox())!
        return rowBounds.y <= y && rowBounds.y + rowBounds.height > y
    }).toBe(true)
    const x = (await row.boundingBox())!.x + 32
    expect(x).toBeLessThan(bounds.x)
    expect(await scroller.evaluate((element, { x, y }) => (
        element.contains(document.elementFromPoint(x, y))
    ), { x, y })).toBe(true)
    const scrollTop = await scroller.evaluate(element => element.scrollTop)
    await page.touchscreen.tap(x, y)
    await expect(page).toHaveURL(/\/sessions\/chat-10$/)
    await expect(actions).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/sessions$/)
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeCloseTo(scrollTop, 0)
})

for (const width of [393, 1280]) {
    test(`switches dock destinations without stacking root pages at ${width}px`, async ({ page }) => {
        await openList(page, { width })
        const titleMetrics = () => page.locator('.session-list-pwa .session-list-heading, .workspace-page-bar')
            .getByRole('heading', { level: 1 }).evaluate(title => {
                const { fontSize, fontWeight, lineHeight } = getComputedStyle(title)
                const { top, height } = title.getBoundingClientRect()
                return { fontSize, fontWeight, lineHeight, center: top + height / 2 }
            })
        const listTitle = await titleMetrics()
        const actions = dock(page)
        const settings = actions.getByRole('button', { name: '设置' })
        const browse = actions.getByRole('button', { name: '浏览' })
        const create = actions.getByRole('button', { name: '创建项目' })
        const listIndex = await page.evaluate(() => history.state.__TSR_index)
        await settings.tap()
        await expect(settings).toHaveAttribute('aria-current', 'page')
        await expect.poll(titleMetrics).toEqual(listTitle)
        const display = page.getByRole('navigation', { name: '设置' }).getByRole('button', { name: /^显示/ })
        await display.tap()
        await expect(page).toHaveURL(/\/settings\/display$/)
        await expect(actions.getByRole('button')).toHaveCount(4)
        await page.getByRole('button', { name: '返回', exact: true }).tap()
        await expect(page).toHaveURL(/\/settings$/)
        await display.tap()
        await expect(page).toHaveURL(/\/settings\/display$/)
        await browse.tap()
        await expect(page).toHaveURL(/\/browse$/)
        await expect(browse).toHaveAttribute('aria-current', 'page')
        await expect.poll(titleMetrics).toEqual(listTitle)
        await create.tap()
        await expect(page).toHaveURL(/\/sessions\/new\?mode=project$/)
        await expect(create).toHaveAttribute('aria-current', 'page')
        await expect.poll(titleMetrics).toEqual(listTitle)
        const historyIndex = await page.evaluate(() => history.state.__TSR_index)
        expect(historyIndex).toBe(listIndex + 1)
        await page.goBack()
        await expect(page).toHaveURL(/\/sessions$/)
        await expect(findButton(page)).toHaveAttribute('aria-current', 'page')
        await expect(findPanel(page)).toHaveCount(0)
        await findButton(page).tap()
        await expect(findPanel(page)).toBeVisible()
    })
}

test('dock selection motion follows rapid tab changes and honors reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await openList(page)
    const actions = dock(page)
    const pill = actions.locator('.session-dock-selection-pill')
    const browse = actions.getByRole('button', { name: '浏览' })
    const settings = actions.getByRole('button', { name: '设置' })
    const selectionOffset = () => actions.evaluate(element => {
        const highlight = element.querySelector('.session-dock-selection-pill')!.getBoundingClientRect()
        const selected = element.querySelector('[aria-current="page"]')!.getBoundingClientRect()
        return Math.max(Math.abs(highlight.left - selected.left), Math.abs(highlight.right - selected.right))
    })
    const clickSettings = () => settings.evaluate((button: HTMLButtonElement) => {
        button.click()
        return button.querySelector('.session-dock-glyph')!.getAnimations().length
    })
    await expect.poll(selectionOffset).toBeLessThan(1)
    await expect(actions.locator('canvas[data-glass-lens]')).toHaveAttribute('aria-hidden', 'true')
    const glassReady = await actions.evaluate(element => {
        if (!element.hasAttribute('data-glass-ready')) return false
        const observer = new MutationObserver(() => {
            if (element.hasAttribute('data-glass-moving')) {
                element.setAttribute('data-test-lens-drawn', '')
                observer.disconnect()
            }
        })
        observer.observe(element, { attributes: true, attributeFilter: ['data-glass-moving'] })
        return true
    })
    // Switch again as soon as the first slide starts, before the selection can settle.
    await pill.evaluate(element => element.addEventListener('transitionstart', () => {
        element.closest('.session-dock')!.querySelector<HTMLButtonElement>('button[aria-label="浏览"]')!.click()
    }, { once: true }))
    expect(await clickSettings()).toBeGreaterThan(0)
    await expect(browse).toHaveAttribute('aria-current', 'page')
    await expect(page).toHaveURL(/\/browse$/)
    if (glassReady) await expect(actions).toHaveAttribute('data-test-lens-drawn', '')
    await expect.poll(selectionOffset).toBeLessThan(1)

    await page.emulateMedia({ reducedMotion: 'reduce' })
    await expect(pill).toHaveCSS('transition-duration', '0s')
    expect(await clickSettings()).toBe(0)
    await expect(settings).toHaveAttribute('aria-current', 'page')
    expect(await selectionOffset()).toBeLessThan(1)
    await page.goBack()
    await expect(findButton(page)).toHaveAttribute('aria-current', 'page')
    expect(await selectionOffset()).toBeLessThan(1)
})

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
    await expect(trigger).toHaveAttribute('aria-current', 'page')
})

test('keeps filter tap targets in place when the hosts fit on one row', async ({ page }) => {
    await openList(page, { layout: 'default', multipleMachines: true })
    await findButton(page).tap()
    const panel = findPanel(page)
    await expect(panel).toBeVisible()
    await panel.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
    const layout = () => panel.evaluate(el => ({
        height: el.getBoundingClientRect().height,
        tabs: el.querySelector('[role="radiogroup"]')!.getBoundingClientRect().top,
        options: el.querySelector('.session-dock-filter-body > [data-open] .session-dock-filter-options')!.getBoundingClientRect().top,
    }))
    const initial = await layout()
    const tabs = panel.getByRole('radio')
    // Reuse the original touch coordinates. Locator.tap() would follow a moving target.
    const points = await tabs.evaluateAll(items => items.map(item => {
        const rect = item.getBoundingClientRect()
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    }))
    for (const index of [1, 2, 0, 1]) {
        const { x, y } = points[index]!
        await page.touchscreen.tap(x, y)
        await expect(tabs.nth(index)).toBeChecked()
        expect(await layout()).toEqual(initial)
    }
    await panel.getByRole('button', { name: 'Windows', exact: true }).tap()
    await expect(panel.getByText('匹配 4 条会话')).toBeVisible()
    expect(await layout()).toEqual(initial)
    const body = panel.locator('.session-dock-filter-body')
    expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
})

test('floats the count and reset over the filter options and above the keyboard', async ({ page }) => {
    await openList(page, { width: 320, layout: 'default', multipleMachines: true })
    await findButton(page).tap()
    const panel = findPanel(page)
    const reset = panel.getByRole('button', { name: '恢复默认', exact: true })
    await expect(reset).toHaveCount(0)
    await panel.getByRole('radio', { name: '主机', exact: true }).tap()
    await panel.getByRole('button', { name: 'Mac', exact: true }).tap()
    await expect(reset).toHaveText('')
    await expect(reset.locator('svg')).toHaveCount(1)
    await expect(reset).toHaveCSS('border-radius', '999px')
    const card = panel.locator('.session-dock-filter-card')
    const filters = panel.locator('.session-dock-filter-body')
    const actions = panel.locator('.session-dock-filter-actions')
    const count = panel.locator('output.session-dock-match-count')
    await expect(count).toHaveText(`匹配 ${projects.length} 条会话`)
    await expect(count).toHaveCSS('border-radius', '999px')
    await expect(panel).toHaveCSS('border-width', '1px')
    await expect(panel).toHaveCSS('border-top-left-radius', '28px')
    await expect(card).toHaveCSS('border-width', '0px')
    await expect(actions).toHaveCSS('border-width', '0px')
    await expect(actions).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    const actionsFitInsidePanel = async () => {
        const [outline, content, countBounds, resetBounds] = await Promise.all([
            panel.boundingBox(), filters.boundingBox(), count.boundingBox(), reset.boundingBox()
        ])
        if (!outline || !content || !countBounds || !resetBounds) return false
        return [countBounds, resetBounds].every(bounds => (
            bounds.y >= content.y
            && bounds.y + bounds.height <= content.y + content.height
            && bounds.y + bounds.height < outline.y + outline.height
            && bounds.x > outline.x
            && bounds.x + bounds.width < outline.x + outline.width
        )) && countBounds.x + countBounds.width < resetBounds.x
    }
    await expect.poll(actionsFitInsidePanel).toBe(true)
    const canTapReset = () => reset.evaluate(button => {
        const { x, y, width, height } = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })
    await expect.poll(canTapReset).toBe(true)
    await expect.poll(() => actions.evaluate(row => {
        const { x, y, width, height } = row.getBoundingClientRect()
        const body = row.parentElement?.querySelector('.session-dock-filter-body')
        return body?.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })).toBe(true)
    await panel.getByRole('radio', { name: '显示', exact: true }).tap()
    await panel.getByRole('button', { name: '更多', exact: true }).tap()
    await panel.getByRole('button', { name: '日期', exact: true }).tap()
    const resetTop = (await reset.boundingBox())!.y
    const lastOption = panel.getByRole('button', { name: /全部标为已读/ })
    await expect.poll(async () => {
        const scrollTop = await filters.evaluate(element => {
            element.scrollTop = element.scrollHeight
            return element.scrollTop
        })
        const optionBounds = (await lastOption.boundingBox())!
        return scrollTop > 0 && optionBounds.y + optionBounds.height <= (await reset.boundingBox())!.y
    }).toBe(true)
    await expect.poll(() => scrollShade(card.locator(':scope > :first-child'), '::after')).toEqual({ active: true, blur: false })
    expect((await reset.boundingBox())!.y).toBeCloseTo(resetTop, 0)
    await expect.poll(canTapReset).toBe(true)
    const input = panel.getByRole('searchbox')
    await input.fill('调整手机')
    await page.evaluate(() => {
        const viewport = window.visualViewport!
        Object.defineProperty(viewport, 'height', { configurable: true, value: 340 })
        viewport.dispatchEvent(new Event('resize'))
    })
    await expect.poll(async () => {
        const outline = (await panel.boundingBox())!
        return outline.y >= 0 && outline.y + outline.height <= 340
            && await actionsFitInsidePanel() && await canTapReset()
    }).toBe(true)
    await reset.tap()
    await expect(reset).toHaveCount(0)
    await expect(input).toHaveValue('调整手机')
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
    // The full panel includes 58px of scroll clearance for the floating controls.
    expect(bounds.height).toBeLessThanOrEqual(700 * 0.35 + 58)
    expect(listBounds.y + listBounds.height).toBeGreaterThan(bounds.y + bounds.height)
    const tabs = panel.getByRole('radiogroup', { name: '筛选', exact: true })
    await expect(tabs.getByRole('radio')).toHaveText(['显示', '主机', '排序'])
    const tabTops = await tabs.getByRole('radio').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top))
    expect(new Set(tabTops).size).toBe(1)
    await expect(panel.getByText('匹配 5 条会话')).toBeVisible()
    await tabs.getByRole('radio', { name: '主机', exact: true }).tap()
    await panel.getByRole('button', { name: 'Windows', exact: true }).tap()
    await expect(panel.getByText('匹配 4 条会话')).toBeVisible()
    await expect(page.locator('[data-device-id="mac"]')).toHaveCount(0)

    const project = page.locator('[data-device-id="win"]').getByRole('button', { name: /HAPI 在此目录新建会话/ })
    await expect(project).toHaveAttribute('aria-expanded', 'true')
    await project.tap()
    await expect(project).toHaveAttribute('aria-expanded', 'false')
    await project.tap()
    await expect(panel).toBeVisible()

    await tabs.getByRole('radio', { name: '显示', exact: true }).tap()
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
    const panelTop = (await panel.boundingBox())!.y
    await page.touchscreen.tap(emptyResults.x + emptyResults.width / 2, panelTop - 20)
    await expect(panel).toHaveCount(0)
    await expect(trigger).toBeFocused()
    await trigger.tap()
    await expect(search).toHaveValue('HAPI')
    await expect(panel.getByRole('button', { name: '归档', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(panel.getByRole('button', { name: '工作中', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await panel.getByRole('button', { name: '工作中', exact: true }).tap()
    await expect(panel.getByText('匹配 2 条会话')).toBeVisible()
    await tabs.getByRole('radio', { name: '排序', exact: true }).tap()
    const matchingRows = scroller.getByRole('button', { name: /HAPI (回归|部署)记录/ })
    await panel.getByRole('button', { name: '最后消息', exact: true }).tap()
    await expect(matchingRows).toHaveText([/HAPI 回归记录/, /HAPI 部署记录/])
    await panel.getByRole('button', { name: '创建时间', exact: true }).tap()
    await expect(matchingRows).toHaveText([/HAPI 部署记录/, /HAPI 回归记录/])
    await panel.getByRole('button', { name: '恢复默认', exact: true }).tap()
    await expect(panel.getByText('匹配 5 条会话')).toBeVisible()
    await expect(search).toHaveValue('HAPI')
})

test('the dock keeps the four destinations available and restores the list scroll', async ({ page }) => {
    await openList(page)
    const scroller = page.locator('[data-scroll-restoration-id="session-list"]')
    const scrollTop = await scroller.evaluate(el => {
        el.scrollTop = el.scrollHeight
        return el.scrollTop
    })
    expect(scrollTop).toBeGreaterThan(20)
    await dock(page).getByRole('button', { name: '设置' }).tap()
    await expect(page).toHaveURL(/\/settings$/)
    await expect(dock(page).getByRole('button', { name: '设置' })).toHaveAttribute('aria-current', 'page')
    await findButton(page).tap()
    await expect(findPanel(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/sessions$/)
    await expect.poll(async () => Math.abs((await scroller.evaluate(el => el.scrollTop)) - scrollTop)).toBeLessThan(2)
    for (const [name, path] of [['浏览', '/browse'], ['创建项目', '/sessions/new']]) {
        await dock(page).getByRole('button', { name }).tap()
        await expect.poll(() => new URL(page.url()).pathname).toBe(path)
        await expect(dock(page).getByRole('button', { name })).toHaveAttribute('aria-current', 'page')
        await page.goBack()
    }
    await scroller.evaluate(el => { el.scrollTop = 0 })
    await page.getByRole('button', { name: /调整手机底部操作栏/ }).first().tap()
    await expect(page).toHaveURL(/\/sessions\/chat-0$/)
    await expect(dock(page)).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: /输入消息/ })).toBeInViewport()
    await page.goBack()
    await expect(findButton(page)).toHaveAttribute('aria-current', 'page')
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
        await expect(dock(page).getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-current', 'page')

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

test('an empty list with no authorized roots keeps all four destinations', async ({ page }) => {
    await openList(page, { roots: false, empty: true })
    const actions = dock(page)
    const browse = actions.getByRole('button', { name: '浏览' })
    await expect(browse).toBeEnabled()
    await browse.tap()
    await expect(page).toHaveURL(/\/browse$/)
    await expect(browse).toHaveAttribute('aria-current', 'page')
    await expect(page.getByText('未启用 workspace 浏览', { exact: true })).toBeVisible()
    await findButton(page).tap()
    await expect(findPanel(page)).toHaveCount(0)
    await findButton(page).tap()
    await expect(findPanel(page).getByRole('searchbox')).toBeVisible()
    await expect(findPanel(page).getByText('匹配 0 条会话')).toBeVisible()
    await expect(actions.getByRole('button', { name: '设置' })).toBeEnabled()
    await actions.getByRole('button', { name: '创建项目' }).tap()
    await expect(page).toHaveURL(/\/sessions\/new\?mode=project$/)
})

test('a regular phone browser keeps the top toolbar and install prompt', async ({ page }) => {
    await openList(page, { displayMode: 'browser' })
    await expect(page.locator('[data-workspace-pwa]')).toHaveCount(0)
    await expectListScrollbar(page, 'left')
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

for (const source of ['project row', 'project form']) {
    test(`late spawn from the ${source} respects the current dock entry`, async ({ page }) => {
        await openList(page)
        await page.route('**/mac/agent-availability', route => route.fulfill({ json: { agents: [{ agent: 'codex', available: true }] } }))
        await page.route('**/mac/paths/exists', route => route.fulfill({ json: { exists: { '/projects/HAPI': true } } }))
        let release!: () => void
        const pending = new Promise<void>(resolve => { release = resolve })
        await page.route('**/mac/spawn', async route => {
            await pending
            await route.fulfill({ json: { type: 'success', sessionId: 'chat-0' } })
        })
        const create = dock(page).getByRole('button', { name: '创建项目' })
        const spawn = page.waitForRequest('**/mac/spawn')
        if (source === 'project form') {
            await create.tap()
            await page.getByRole('textbox', { name: '目录', exact: true }).fill('/projects/HAPI')
            await page.getByRole('button', { name: '创建', exact: true }).tap()
        } else {
            await page.getByRole('button', { name: /HAPI 在此目录新建会话/ }).getByRole('button', { name: '在此目录新建会话', exact: true }).tap()
        }
        await spawn
        await dock(page).getByRole('button', { name: '设置' }).tap()
        await expect(page).toHaveURL(/\/settings$/)
        if (source === 'project form') {
            // Returning to the same URL via the dock replaces the original form entry.
            await create.tap()
            await expect(page).toHaveURL(/\/sessions\/new\?mode=project$/)
        }
        const entry = await page.evaluate(() => history.state.__TSR_key)
        const refreshed = page.waitForResponse('**/api/sessions')
        release()
        await (await refreshed).finished()
        expect(await page.evaluate(() => history.state.__TSR_key)).toBe(entry)
    })
}

for (const width of [320, 393, 1280]) {
    test(`project settings preserve the selected permission and worktree at ${width}px`, async ({ page, browserName }) => {
        if (width === 393 && browserName === 'chromium') {
            const cdp = await page.context().newCDPSession(page)
            await cdp.send('Emulation.setSafeAreaInsetsOverride', {
                insets: { top: 59, bottom: 34, left: 0, right: 0 },
            })
        }
        await openList(page, { width })
        if (width === 393) await page.setViewportSize({ width, height: 852 })
        await page.route('**/mac/paths/exists', route => route.fulfill({ json: { exists: { '/projects/HAPI': true } } }))
        await page.route('**/api/machines/mac/agent-availability', route => route.fulfill({ json: {
            agents: [{ agent: 'codex', available: true }],
        } }))
        await dock(page).getByRole('button', { name: '创建项目' }).tap()
        const directory = page.getByRole('textbox', { name: '目录', exact: true })
        await expect(directory).toHaveCSS('font-size', '16px')
        await expect.poll(() => directory.evaluate(input => input.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
        if (width === 320) await page.addStyleTag({ content: 'html { --app-font-scale: 1.25 !important; }' })
        await directory.fill('/projects/HAPI')
        await directory.blur()
        await page.getByText('工作树', { exact: true }).tap()
        const worktree = page.getByRole('textbox', { name: '工作树名称' })
        await worktree.fill('feature/visual-test')
        const actions = page.locator('.project-actions')
        if (width === 393) {
            await page.evaluate(() => {
                const viewport = window.visualViewport!
                Object.defineProperty(viewport, 'height', { configurable: true, value: 380 })
                viewport.dispatchEvent(new Event('resize'))
            })
            await expect.poll(async () => {
                const field = (await worktree.boundingBox())!
                const buttons = (await actions.boundingBox())!
                return buttons.y + buttons.height < 380 && field.y + field.height <= buttons.y + 1
            }).toBe(true)
            await expect(worktree).toBeFocused()
            await page.evaluate(() => {
                const viewport = window.visualViewport!
                Reflect.deleteProperty(viewport, 'height')
                viewport.dispatchEvent(new Event('resize'))
            })
            await expect.poll(async () => (await actions.boundingBox())!.y).toBeGreaterThan(380)
        }
        const summary = page.locator('.project-options summary')
        await expect(summary).toContainText('模型 · 默认')
        const fields = page.locator('.project-scroll')
        // The collapsed summary can be behind a floating button until the form scrolls.
        await fields.evaluate(element => { element.scrollTop = element.scrollHeight })
        await summary.tap()
        const dockBounds = (await dock(page).boundingBox())!
        const scrollBounds = (await fields.boundingBox())!
        expect(scrollBounds.y + scrollBounds.height).toBeGreaterThanOrEqual(dockBounds.y + dockBounds.height)
        await fields.evaluate(element => { element.scrollTop = 0 })
        const initialY = (await actions.boundingBox())!.y
        await fields.evaluate(element => { element.scrollTop = element.scrollHeight })
        if (width === 320) expect(await fields.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
        const lastOption = page.locator('.project-options').getByRole('combobox').last()
        const actionBounds = (await actions.boundingBox())!
        const lastBounds = (await lastOption.boundingBox())!
        expect(actionBounds.y).toBeCloseTo(initialY, 0)
        expect(lastBounds.y + lastBounds.height).toBeLessThanOrEqual(actionBounds.y)
        expect(actionBounds.y + actionBounds.height).toBeLessThanOrEqual(dockBounds.y)
        // Both floating buttons must receive taps, but their gap belongs to the form below.
        await actions.getByRole('button', { name: '取消' }).tap({ trial: true })
        await actions.getByRole('button', { name: '创建', exact: true }).tap({ trial: true })
        expect(await fields.evaluate(scroll => {
            const [cancel, create] = document.querySelectorAll('.project-actions button')
            const left = cancel.getBoundingClientRect()
            const right = create.getBoundingClientRect()
            return scroll.contains(document.elementFromPoint((left.right + right.left) / 2, left.top + left.height / 2))
        })).toBe(true)
        const permission = page.getByRole('combobox', { name: '权限模式' })
        await permission.tap()
        const menu = page.getByRole('listbox')
        await expect(menu).toHaveAttribute('data-presentation', width < 500 ? 'sheet' : 'popover')
        await expect(menu).toBeInViewport({ ratio: 1 })
        await page.keyboard.press('Escape')
        await expect(menu).toHaveCount(0)
        await expect(permission).toBeFocused()
        await expect(permission).toContainText('默认')
        await permission.press('Enter')
        const readOnly = page.getByRole('option', { name: 'Read Only' })
        if (width < 500) {
            // Locator.tap scrolls the SDK's snap viewport and dismisses the sheet.
            // Check the actual hit target, then tap without scrolling it again.
            await expect(menu).toBeInViewport({ ratio: 1 })
            const point = await readOnly.evaluate(option => {
                const rect = option.getBoundingClientRect()
                const x = rect.left + rect.width / 2
                const y = rect.top + rect.height / 2
                return { x, y, hit: option.contains(document.elementFromPoint(x, y)) }
            })
            expect(point.hit).toBe(true)
            await page.touchscreen.tap(point.x, point.y)
        } else {
            await readOnly.tap()
        }
        await expect(permission).toContainText('Read Only')
        await expect(menu).toHaveCount(0)
        await summary.tap()
        await expect(summary).toContainText('权限 · Read Only')
        await expect(worktree).toHaveValue('feature/visual-test')
        await expect(page.getByRole('button', { name: '创建', exact: true })).toBeInViewport({ ratio: 1 })
        await expect(dock(page).getByRole('button')).toHaveCount(4)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    })
}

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
    const machine = page.getByRole('combobox', { name: '主机', exact: true })
    await machine.tap()
    await expect(page.getByRole('listbox')).toHaveAttribute('data-presentation', 'sheet')
    await page.getByRole('option', { name: /Windows/ }).tap()
    await expect(machine).toContainText('Windows')
    await expect(page.locator('.project-options summary')).toContainText('权限 · 默认')
    await expect(page.locator('.project-form select')).toHaveCount(0)
    await page.getByRole('textbox', { name: '目录', exact: true }).fill(directory)
    await page.getByRole('button', { name: '创建', exact: true }).tap()
    await expect(page.getByText('目录不存在。再次点击按钮将自动新建该目录。')).toBeVisible()
    expect(spawns).toBe(0)
    const spawn = page.waitForRequest(request => request.url().endsWith('/machines/win/spawn'))
    await page.getByRole('button', { name: '创建并新建目录', exact: true }).tap()
    expect((await spawn).postDataJSON()).toMatchObject({ directory, agent: 'codex', sessionType: 'simple' })
    await expect(page).toHaveURL(/\/sessions\/win-idle$/)
    expect(spawns).toBe(1)
    await expect(dock(page)).toHaveCount(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/sessions$/)
})

// Measure the text itself. An h1 can fill the viewport while its label hugs the back button.
async function expectCenteredHeading(header: Locator) {
    const heading = header.getByRole('heading', { level: 1 })
    await expect(heading).toBeVisible()
    await expect.poll(() => heading.evaluate(title => {
        const label = title.querySelector('span') ?? title
        const range = document.createRange()
        range.selectNodeContents(label)
        const text = range.getBoundingClientRect()
        const { left, right } = label.scrollWidth > label.clientWidth ? label.getBoundingClientRect() : text
        return Math.abs((left + right) / 2 - window.innerWidth / 2)
    })).toBeLessThanOrEqual(1)
    const bounds = await heading.evaluate(title => {
        const label = title.querySelector('span') ?? title
        const range = document.createRange()
        range.selectNodeContents(label)
        const text = range.getBoundingClientRect()
        const box = label.getBoundingClientRect()
        return { left: Math.max(box.left, text.left), right: Math.min(box.right, text.right) }
    })
    expect(bounds.right).toBeGreaterThan(bounds.left)
    const controls = await header.getByRole('button').evaluateAll(buttons => buttons.map(button => {
        const { left, right, width, height } = button.getBoundingClientRect()
        return { left, right, width, height }
    }).sort((a, b) => a.left - b.left))
    let edge = 0
    for (const control of controls) {
        expect(control.width).toBeGreaterThanOrEqual(44)
        expect(control.height).toBeGreaterThanOrEqual(44)
        expect(control.left).toBeGreaterThanOrEqual(edge)
        expect(control.right <= bounds.left || control.left >= bounds.right).toBe(true)
        edge = control.right
    }
}

test('standalone titles stay centered between tappable controls at 320px', async ({ page }) => {
    await openList(page, { width: 320, displayMode: 'standalone' })
    await expectCenteredHeading(page.locator('.session-list-pwa .session-list-heading'))
    const header = page.locator('.workspace-page-bar')
    await dock(page).getByRole('button', { name: '设置' }).tap()
    await expectCenteredHeading(header)
    await page.getByRole('navigation', { name: '设置' }).getByRole('button', { name: /^显示/ }).tap()
    await expect(header.getByRole('heading', { name: '显示', exact: true })).toBeVisible()
    await expectCenteredHeading(header)
    await header.getByRole('button', { name: '返回', exact: true }).tap()
    await expect(page).toHaveURL(/\/settings$/)
    await dock(page).getByRole('button', { name: '创建项目' }).tap()
    await expect(header.getByRole('heading', { name: '创建项目', exact: true })).toBeVisible()
    await expectCenteredHeading(header)

    // The plain route includes a two-button group beside the long picker title.
    await page.goto('/sessions/new')
    await expect(header.getByRole('button')).toHaveCount(3)
    await expectCenteredHeading(header)
    await page.addStyleTag({ content: 'html { --app-font-scale: 1.25 !important; }' })
    await expectCenteredHeading(header)
    await expect.poll(() => header.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
    await header.getByRole('button', { name: '创建项目', exact: true }).tap({ trial: true })
    await header.getByRole('button', { name: '浏览目录' }).tap()
    await expect(page).toHaveURL(/\/browse$/)
    await expect(header.getByRole('heading', { name: '浏览', exact: true })).toBeVisible()
    await expectCenteredHeading(header)
})

function scrollShade(heading: Locator, pseudo = '::before') {
    return heading.evaluate((element, pseudo) => {
        const layer = getComputedStyle(element, pseudo)
        return {
            active: layer.content !== 'none' && layer.backgroundImage.includes('linear-gradient'),
            blur: (layer.getPropertyValue('backdrop-filter') || layer.getPropertyValue('-webkit-backdrop-filter')).includes('blur(')
        }
    }, pseudo)
}

test('glass heading keeps the first row clear and the activity control clickable over scrolling sessions', async ({ page }) => {
    await openList(page, { layout: 'default', multipleMachines: true, archivedPerProject: 3 })
    const heading = page.locator('.session-list-pwa .session-list-heading')
    const activity = heading.getByRole('button', { name: '活动视图' })
    const row = page.locator('.session-list-recent [data-session-row-id]').first()
    const scroll = page.locator('[data-scroll-restoration-id="session-list"]')
    await expect(row).toBeVisible()
    await expectCenteredHeading(heading)
    const logo = heading.locator('svg:has(use[href$="#inkite"])')
    await expect(logo).toBeVisible()
    const mark = (await logo.boundingBox())!
    expect(mark.x + mark.width).toBeLessThan((await heading.locator('h1 span').boundingBox())!.x)
    const headerShade = () => scrollShade(heading)
    await expect.poll(headerShade).toEqual({ active: false, blur: false })
    const rect = (await heading.boundingBox())!
    expect((await row.boundingBox())!.y).toBeGreaterThanOrEqual(rect.y + rect.height - 1)
    expect((await scroll.boundingBox())!.y).toBeLessThan(rect.y + rect.height - 1)
    // A ready lens can still be sampling the frosted header instead of the list.
    // Probe the canvas behind the icon with a known colour in the empty top padding.
    if (await page.evaluate(() => Boolean(document.createElement('canvas').getContext('webgl2')))) {
        await expect(activity).toHaveAttribute('data-glass-ready', '')
        await scroll.evaluate(node => {
            node.style.backgroundColor = 'red'
            node.scrollTop = 1
        })
        await expectRedBackdrop(activity)
        await scroll.evaluate(node => node.style.removeProperty('background-color'))
    }
    await scroll.evaluate(node => { node.scrollTop = 36 })
    await expect.poll(headerShade).toEqual({ active: true, blur: false })
    await scroll.evaluate(node => { node.scrollTop = 0 })
    await expect.poll(headerShade).toEqual({ active: false, blur: false })
    await scroll.evaluate(node => { node.scrollTop = 36 })
    await expect.poll(async () => (await row.boundingBox())!.y).toBeLessThan(rect.y + rect.height - 1)
    expect((await heading.boundingBox())!.y).toBeCloseTo(rect.y, 0)
    await activity.tap()
    await expect(activity).toHaveAttribute('aria-pressed', 'true')
    await expect(page).toHaveURL(/\/sessions$/)
})

test('project search stays above the list and remains editable while scrolled', async ({ page }) => {
    await openList(page, { layout: 'default' })
    // The dock opens mode=project. The plain route opens the project picker.
    await page.goto('/sessions/new')
    const scroll = page.locator('.workspace-page-content.app-scroll-y')
    const search = scroll.getByRole('searchbox')
    await expect(search).toBeVisible()
    const restingTop = (await search.boundingBox())!.y
    await scroll.evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect.poll(() => scroll.evaluate(node => node.scrollTop)).toBeGreaterThan(0)
    const header = (await page.locator('.workspace-page-bar').boundingBox())!
    expect((await search.boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height - 1)
    // The header's overlap is already reserved by scrollport padding.
    expect((await search.boundingBox())!.y).toBeLessThanOrEqual(restingTop + 1)
    expect(restingTop - header.y - header.height).toBeLessThanOrEqual(24)
    await search.tap()
    await search.fill('HAPI')
    await expect(search).toHaveValue('HAPI')
    await expect(scroll.getByRole('button', { name: /HAPI/ }).first()).toBeVisible()
})

test('PWA scroll shading stays on its own page, including retained sessions and settings subpages', async ({ page }) => {
    await openList(page, { layout: 'default', archivedPerProject: 3 })
    await page.setViewportSize({ width: 393, height: 540 })
    const list = page.locator('[data-scroll-restoration-id="session-list"]')
    const actions = dock(page)
    const check = (header: Locator, active: boolean) => expect.poll(() => scrollShade(header)).toEqual({ active, blur: false })
    await expect(list.locator('[data-session-row-id]').first()).toBeVisible()
    await list.evaluate(el => { el.scrollTop = 100 })
    await check(page.locator('.session-list-pwa .session-list-heading'), true)
    await actions.getByRole('button', { name: '设置' }).tap()
    const settings = page.locator('.settings-page-header')
    await check(settings, false)
    await page.getByRole('navigation', { name: '设置' }).getByRole('button', { name: /^显示/ }).tap()
    await expect(settings.getByText('显示', { exact: true })).toBeVisible()
    await check(settings, false)
    await page.locator('main.app-scroll-y').evaluate(el => { el.scrollTop = 80 })
    await check(settings, true)
    await actions.getByRole('button', { name: '创建项目' }).tap()
    const pageBar = page.locator('header.workspace-page-bar')
    await expect(page.locator('.project-basics')).toBeVisible()
    await check(pageBar, false)
    await page.locator('.project-scroll').evaluate(el => { el.scrollTop = 84 })
    await check(pageBar, true)
    await actions.getByRole('button', { name: '浏览' }).tap()
    await expect(pageBar.getByRole('heading', { name: '浏览' })).toBeVisible()
    await check(pageBar, false)
    await findButton(page).tap()
    await check(page.locator('.session-list-pwa .session-list-heading'), true)
    await list.evaluate(el => { el.scrollTop = 0 })
    await check(page.locator('.session-list-pwa .session-list-heading'), false)
})

test('PWA transcript and outline fade their own scrolling edge without blurring the heading', async ({ page }) => {
    await openList(page, { layout: 'default' })
    const now = Date.now()
    const items = Array.from({ length: 30 }, (_, index) => ({
        messageId: 'prompt-' + index, label: '回顾问题 ' + index, seq: index + 1, createdAt: now + index, invokedAt: now + index
    }))
    await page.route('**/sessions/chat-0/messages*', route => route.fulfill({ json: {
        messages: items.map(item => ({ ...item, id: item.messageId, content: { role: 'user', content: { type: 'text', text: item.label } } })),
        page: { direction: 'latest', limit: 50, epoch: 0, hasMore: false }
    } }))
    await page.route('**/sessions/chat-0/outline*', route => route.fulfill({ json: {
        items, page: { epoch: 0, hasMore: false, nextBeforeAt: null, nextBeforeSeq: null, reset: false }
    } }))
    await page.locator('[data-session-row-id="chat-0"] .session-list-item').first().tap()
    const header = page.locator('.chat-header')
    await expect(header).toBeVisible()
    await expect.poll(() => scrollShade(header)).toEqual({ active: false, blur: false })
    await expect.poll(() => scrollShade(page.locator('[data-thread-reading-area]'))).toEqual({ active: true, blur: false })
    await header.getByRole('button', { name: '更多操作' }).tap()
    await page.getByRole('menuitem', { name: '会话大纲' }).tap()
    const outline = page.locator('[data-conversation-outline]')
    const toolbar = outline.locator('[data-outline-toolbar]')
    await expect.poll(() => scrollShade(toolbar, '::after')).toEqual({ active: true, blur: false })
    await outline.locator('.app-scroll-y').evaluate(el => { el.scrollTop = 0 })
    await expect.poll(() => scrollShade(toolbar, '::after')).toEqual({ active: false, blur: false })
    await expect(toolbar.getByRole('searchbox')).toBeVisible()
    await toolbar.getByRole('button', { name: '关闭' }).tap()
    await expect(outline).toHaveCount(0)
    await expect.poll(() => scrollShade(header)).toEqual({ active: false, blur: false })
})

test('PWA context details follow live root state when the loaded page only has cumulative usage', async ({ page }) => {
    let deliver!: (body: string) => void
    const eventStream = new Promise<string>(resolve => { deliver = resolve })
    await openList(page, { layout: 'default', eventStream })
    await page.route('**/sessions/chat-0/messages*', route => route.fulfill({ json: {
        messages: [{
            id: 'billing', seq: 1, createdAt: Date.now(), content: { role: 'agent', content: {
                type: 'codex', data: { type: 'token_count', info: { total: { inputTokens: 9_123_000, outputTokens: 3_000 } } }
            } }
        }],
        page: { direction: 'latest', limit: 50, epoch: 0, hasMore: false }
    } }))
    await page.locator('[data-session-row-id="chat-0"] .session-list-item').first().tap()
    const context = page.getByRole('button', { name: '上下文详情' })
    await expect(context).toHaveAccessibleDescription('暂未上报上下文用量')
    await context.tap()
    const details = page.getByRole('dialog', { name: '上下文详情' })
    await expect(details).toContainText('暂未上报上下文用量')
    const usage = { contextSize: 90_000, cacheRead: 86_000, contextWindow: 258_000, updatedAt: Date.now(), source: 'live' }
    const event = (version: number, codexContextUsage: typeof usage | null) => 'data: ' + JSON.stringify({
        type: 'session-updated', sessionId: 'chat-0', data: { agentState: { version, value: { codexContextUsage } } }
    }) + '\n\n'
    deliver(event(3, usage) + event(2, null))
    await expect(context).toHaveAccessibleDescription('使用：90k（35%）')
    await expect(details).toContainText('窗口：258k')
    await expect(details).toContainText('缓存：86k')
    await expect(details).toContainText('剩余：168k（65%）')
    await expect(details).toContainText('Codex 实时上报')
    await expect(details).toBeInViewport({ ratio: 1 })
})
