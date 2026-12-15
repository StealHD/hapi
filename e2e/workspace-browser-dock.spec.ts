import { expect, test, type Locator, type Page } from '@playwright/test'
import { REQUIRED_MACHINE_CAPABILITIES } from '../shared/src/runnerCapabilities'

test.use({ hasTouch: true, serviceWorkers: 'block' })

const windowsProjects = 'D:\\Projects'
const windowsArchive = 'E:\\Archive'

async function expectAnchoredMenu(trigger: Locator, menu: Locator, side: 'bottom' | 'top' = 'bottom') {
    await expect(menu).toHaveAttribute('data-presentation', 'popover')
    await expect(menu).toHaveAttribute('data-side', side)
    await expect(menu).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => {
        const anchor = (await trigger.boundingBox())!
        const popup = (await menu.boundingBox())!
        const gap = side === 'bottom' ? popup.y - anchor.y - anchor.height : anchor.y - popup.y - popup.height
        return Math.abs(gap - 5)
    }).toBeLessThanOrEqual(1)
}

test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
        localStorage.setItem('hapi_access_token::' + location.origin, 'fixture')
        localStorage.setItem('hapi-lang', 'en')
    })
    const mac = {
        id: 'mac', active: true,
        metadata: { host: 'Mac', platform: 'darwin', capabilities: REQUIRED_MACHINE_CAPABILITIES, workspaceRoots: ['/projects'] },
    }
    const windows = {
        id: 'windows', active: true,
        metadata: { host: 'Windows', platform: 'win32', capabilities: REQUIRED_MACHINE_CAPABILITIES, workspaceRoots: [windowsProjects, windowsArchive] },
    }
    const folders = Array.from({ length: 36 }, (_, i) => ({ name: 'Folder ' + String(i).padStart(2, '0'), type: 'directory' }))
    await page.route(url => url.pathname.startsWith('/api/'), route => {
        const path = new URL(route.request().url()).pathname
        if (path === '/api/auth') {
            const claims = Buffer.from(JSON.stringify({ ns: 'fixture', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
            return route.fulfill({ json: { token: 'fixture.' + claims + '.fixture', user: { id: 'fixture' } } })
        }
        if (path === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' })
        if (path === '/api/machines') return route.fulfill({ json: { machines: [mac, windows] } })
        if (path === '/api/machines/mac/list-directory') {
            const atRoot = route.request().postDataJSON().path === '/projects'
            return route.fulfill({ json: { success: true, entries: atRoot ? folders : [] } })
        }
        if (path === '/api/features') return route.fulfill({ json: { githubPrAwareness: { enabled: false }, inputTranslation: { available: false } } })
        return route.fulfill({ json: { success: true, sessions: [], entries: [], accounts: [], settings: {} } })
    })
})

for (const width of [393, 1280]) {
    test(`directories scroll behind the PWA dock and remain actionable at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 })
        await page.goto('/browse')
        const target = page.getByRole('button', { name: 'Folder 22', exact: true })
        const last = page.getByRole('button', { name: 'Folder 35', exact: true })
        const dock = page.locator('.session-dock')
        await expect(target).toBeVisible()
        const scroller = page.locator('.app-scroll-y').filter({ has: target })
        const bounds = (await dock.boundingBox())!
        const y = bounds.y + bounds.height / 2
        const shade = () => page.locator('.workspace-browser-tools').evaluate(el => getComputedStyle(el, '::after').backgroundImage)
        await expect.poll(shade).toBe('none')
        await scroller.evaluate(el => { el.scrollTop = el.scrollHeight })
        await expect.poll(shade).toContain('linear-gradient')
        await expect.poll(async () => {
            const row = (await last.boundingBox())!
            return row.y + row.height <= bounds.y
        }).toBe(true)

        await target.evaluate((el, y) => {
            const scroller = el.closest('.app-scroll-y')!
            const rect = el.getBoundingClientRect()
            scroller.scrollTop += rect.top + rect.height / 2 - y
        }, y)
        const x = Math.min(bounds.x - 2, (await target.boundingBox())!.x + 24)
        await expect.poll(() => target.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), { x, y })).toBe(true)
        // In the center the glass owns the tap and the same row paints underneath.
        const center = { x: bounds.x + bounds.width / 2, y }
        expect(await dock.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), center)).toBe(true)
        expect(await target.evaluate((el, point) => document.elementsFromPoint(point.x, point.y).includes(el), center)).toBe(true)
        await page.touchscreen.tap(x, y)
        const start = page.getByRole('button', { name: 'Start Session', exact: true })
        await expect(start).toHaveAttribute('title', '/projects/Folder 22')
        await start.tap()
        await expect(page).toHaveURL(/\/sessions\/new\?/)
        expect(new URL(page.url()).searchParams.get('directory')).toBe('/projects/Folder 22')
        expect(new URL(page.url()).searchParams.get('machineId')).toBe('mac')
    })
}

test('choosing a directory preserves project mode and accessible toolbar targets', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 740 })
    await page.goto('/sessions/new?mode=project')
    await page.locator('.project-basics').getByRole('combobox').first().tap()
    await expect(page.getByRole('listbox')).toHaveAttribute('data-presentation', 'sheet')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox')).toHaveCount(0)
    await page.getByRole('button', { name: 'Browse', exact: true }).first().tap()
    await expect(page).toHaveURL(/\/browse\?/)
    await page.getByRole('button', { name: 'Folder 03', exact: true }).tap()
    const choose = page.getByRole('button', { name: 'Use this folder', exact: true })
    await expect(choose).toHaveAttribute('title', '/projects/Folder 03')
    for (const name of ['Go up', 'Refresh', 'Show hidden']) {
        const button = page.getByRole('button', { name, exact: true })
        const bounds = (await button.boundingBox())!
        expect(Math.min(bounds.width, bounds.height)).toBeGreaterThanOrEqual(44)
    }
    await choose.tap()
    await expect(page).toHaveURL(/\/sessions\/new\?/)
    const search = new URL(page.url()).searchParams
    expect(search.get('directory')).toBe('/projects/Folder 03')
    expect(search.get('machineId')).toBe('mac')
    expect(search.get('mode')).toBe('project')
})

async function browseFromReadOnlyProject(page: Page) {
    await page.setViewportSize({ width: 768, height: 930 })
    await page.route('**/agent-availability', route => route.fulfill({ json: {
        agents: [{ agent: 'codex', available: true }],
    } }))
    await page.goto('/sessions/new?mode=project')
    await expect(page.getByRole('radio', { name: 'Codex' })).toBeChecked()
    await page.getByRole('textbox', { name: 'Directory' }).fill('/projects/original')
    const summary = page.locator('.project-options summary')
    await summary.click()
    await page.getByRole('combobox', { name: 'Permission Mode' }).click()
    await page.getByRole('option', { name: 'Read Only' }).click()
    await summary.click()
    await expect(summary).toContainText('Permissions · Read Only')
    await page.locator('.project-basics').getByRole('button', { name: 'Browse' }).click()
    await expect(page.getByRole('button', { name: 'Use this folder' })).toBeVisible()
}

test('leaving the directory picker through the dock discards its launch permissions', async ({ page }) => {
    await browseFromReadOnlyProject(page)
    const dock = page.locator('.session-dock')
    await dock.getByRole('button', { name: 'Settings' }).click()
    await expect(page).toHaveURL(/\/settings$/)
    await dock.getByRole('button', { name: 'Browse' }).click()
    await page.getByRole('button', { name: 'Folder 03' }).click()
    await page.getByRole('button', { name: 'Start Session' }).click()
    await expect(page.getByRole('textbox', { name: 'Directory' })).toHaveValue('/projects/Folder 03')
    await expect(page.locator('.project-options summary')).toContainText('Permissions · Default')
})

test('the project draft survives Back and choosing a folder on the same machine', async ({ page }) => {
    await browseFromReadOnlyProject(page)
    await page.getByRole('button', { name: 'Back', exact: true }).click()
    const directory = page.getByRole('textbox', { name: 'Directory' })
    const summary = page.locator('.project-options summary')
    await expect(directory).toHaveValue('/projects/original')
    await expect(summary).toContainText('Permissions · Read Only')
    await page.locator('.project-basics').getByRole('button', { name: 'Browse' }).click()
    await page.getByRole('button', { name: 'Folder 03' }).click()
    await page.getByRole('button', { name: 'Use this folder' }).click()
    await expect(directory).toHaveValue('/projects/Folder 03')
    await expect(summary).toContainText('Permissions · Read Only')
})

test('choosing a folder on another machine drops the project draft', async ({ page }) => {
    await browseFromReadOnlyProject(page)
    await page.getByRole('combobox').first().click()
    await page.getByRole('option', { name: /Windows/ }).click()
    await page.getByRole('button', { name: 'Use this folder' }).click()
    await expect(page.getByRole('textbox', { name: 'Directory' })).toHaveValue(windowsProjects)
    await expect(page.locator('.project-options summary')).toContainText('Permissions · Default')
})

test('switches machines and workspace roots in the narrow browser toolbar', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/browse')
    const start = page.getByRole('button', { name: 'Start Session', exact: true })
    await expect(start).toHaveAttribute('title', '/projects')
    const machine = page.getByRole('combobox').first()
    const options = page.getByRole('listbox')
    await machine.tap()
    await expectAnchoredMenu(machine, options)
    await expect(options.getByRole('option', { selected: true })).toContainText('Mac')

    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Escape')
    await expect(options).toHaveCount(0)
    await expect(machine).toBeFocused()
    await expect(start).toHaveAttribute('title', '/projects')

    await machine.press('Enter')
    await expect(options.getByRole('option', { name: /Windows/ })).toBeVisible()
    const firstListing = page.waitForRequest(req =>
        req.url().endsWith('/api/machines/windows/list-directory') && req.postDataJSON().path === windowsProjects
    )
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    await firstListing
    await expect(start).toHaveAttribute('title', windowsProjects)
    await expect(options).toHaveCount(0)

    const root = page.getByRole('combobox').nth(1)
    await root.tap()
    await expectAnchoredMenu(root, options)
    await expect(options.getByRole('option', { selected: true })).toContainText(windowsProjects)
    const secondListing = page.waitForRequest(req =>
        req.url().endsWith('/api/machines/windows/list-directory') && req.postDataJSON().path === windowsArchive
    )
    await options.getByRole('option', { name: /Archive/ }).tap()
    await secondListing
    await expect(start).toHaveAttribute('title', windowsArchive)
    await start.tap()
    await expect(page).toHaveURL(/\/sessions\/new\?/)
    const params = new URL(page.url()).searchParams
    expect(params.get('machineId')).toBe('windows')
    expect(params.get('directory')).toBe(windowsArchive)
})

test('a long directory menu keeps its selection visible when rotated with large text', async ({ page }) => {
    const roots = Array.from({ length: 25 }, (_, index) => '/projects/' + index)
    await page.route('**/api/machines', route => route.fulfill({ json: { machines: [{
        id: 'mac', active: true,
        metadata: { host: 'Mac', platform: 'darwin', capabilities: REQUIRED_MACHINE_CAPABILITIES, workspaceRoots: roots },
    }] } }))
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto('/browse')
    await page.addStyleTag({ content: 'html { --app-font-scale: 1.25 !important; }' })
    const root = page.getByRole('combobox').nth(1)
    const options = page.getByRole('listbox')
    const selected = options.getByRole('option', { selected: true })
    await root.tap()
    await expectAnchoredMenu(root, options)
    expect(await options.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await expect(root).toContainText('/projects/24')
    await root.tap()
    await expect(selected).toBeInViewport({ ratio: 0.99 })
    await page.setViewportSize({ width: 640, height: 280 })
    await expectAnchoredMenu(root, options, 'top')
    await expect(selected).toBeInViewport({ ratio: 0.99 })
    await page.touchscreen.tap(620, 100)
    await expect(options).toHaveCount(0)
    await expect(root).toContainText('/projects/24')
})
