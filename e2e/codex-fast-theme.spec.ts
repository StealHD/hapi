import { expect, test } from '@playwright/test'

test('Fast toggle stays legible across light, dark, OLED and custom button colors', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/e2e-fixtures/codex-fast-theme.html')
    await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' })
    const more = page.getByRole('button', { name: 'More tools' })
    await more.click()
    const toggle = page.getByRole('button', { name: 'Fast Mode' })
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')

    for (const theme of ['light', 'dark', 'oled', 'custom'] as const) {
        await page.evaluate((value) => {
            document.documentElement.dataset.theme = value === 'custom' ? 'dark' : value
            if (value === 'custom') {
                document.documentElement.style.setProperty('--app-button', '#facc15')
                document.documentElement.style.setProperty('--app-button-text', '#111827')
            }
        }, theme)
        const ratio = await toggle.evaluate((button) => {
            const style = getComputedStyle(button)
            const luminance = (color: string) => {
                const rgb = color.match(/[\d.]+/g)?.slice(0, 3).map(Number)
                if (!rgb || rgb.length !== 3) throw new Error(`Unsupported color: ${color}`)
                const linear = rgb.map(value => {
                    const channel = value / 255
                    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
                })
                return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
            }
            const foreground = luminance(style.color)
            const background = luminance(style.backgroundColor)
            return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
        })
        expect(ratio, `${theme} Fast button contrast`).toBeGreaterThanOrEqual(4.5)
    }
    await toggle.click()
    await more.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    await more.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
})

test('phone composer keeps each picker on one row and above its trigger', async ({ page }) => {
    // Returning user. On first use the mention hint consumes the first Escape.
    await page.addInitScript(() => localStorage.setItem('hapi.fue.v1.rich-composer-mentions', '1'))
    await page.setViewportSize({ width: 393, height: 725 })
    await page.goto('/e2e-fixtures/codex-fast-theme.html')
    const toolbar = page.getByTestId('composer-toolbar-items')
    await expect(toolbar).toBeVisible()
    for (const [width, height, scale] of [[393, 725, 1], [375, 520, 1], [320, 410, 1.25]]) {
        await page.setViewportSize({ width, height })
        await page.evaluate(value => document.documentElement.style.setProperty('--app-font-scale', String(value)), scale)
        const bounds = await toolbar.evaluate(node => ({
            overflow: node.scrollWidth - node.clientWidth,
            height: node.clientHeight,
            clipped: Array.from(node.querySelectorAll<HTMLElement>('.composer-selector span'))
                .filter(label => label.clientWidth && label.scrollWidth > label.clientWidth + 1)
                .map(label => label.textContent)
        }))
        expect(bounds.overflow).toBe(0)
        expect(bounds.height).toBeLessThanOrEqual(48)
        expect(bounds.clipped).toEqual([])
        for (const section of ['model', 'effort', 'permission']) {
            const trigger = toolbar.locator('[data-composer-item="' + section + '"] button')
            await trigger.click()
            const panel = page.locator('[data-composer-picker="' + section + '"]')
            await expect(panel).toBeInViewport({ ratio: 1 })
            await expect(panel.locator('button[aria-pressed="true"]').first()).toBeVisible()
            await expect(trigger).toHaveAttribute('aria-expanded', 'true')
            const box = await panel.boundingBox()
            expect(box!.y + box!.height).toBeLessThan((await trigger.boundingBox())!.y)
        }
        await page.keyboard.press('Escape')
        await expect(page.locator('[data-composer-picker]')).toHaveCount(0)
    }
})

test('changing a long model, effort and permission updates only the corresponding selector', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 560 })
    await page.goto('/e2e-fixtures/codex-fast-theme.html')
    const toolbar = page.getByTestId('composer-toolbar-items')
    for (const [section, value] of [
        ['model', 'Long model display name for a narrow toolbar'],
        ['effort', 'Medium'],
        ['permission', 'Read Only']
    ]) {
        const trigger = toolbar.locator('[data-composer-item="' + section + '"] button')
        await trigger.click()
        const panel = page.locator('[data-composer-picker="' + section + '"]')
        const choice = panel.getByRole('button', { name: value, exact: true })
        await choice.click()
        await expect(panel).toHaveCount(0)
        await expect(trigger).toHaveAccessibleName(new RegExp(value))
        await trigger.click()
        await expect(choice).toHaveAttribute('aria-pressed', 'true')
        await trigger.click()
    }
    await expect(toolbar.getByRole('button', { name: /Long model display name/ })).toBeVisible()
    const level = toolbar.getByRole('button', { name: 'Medium' })
    await expect(level).toBeVisible()
    expect(await level.locator('span').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    expect(await toolbar.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
})

test('expanded editor keeps collaboration choices visible below its top toolbar', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto('/e2e-fixtures/codex-fast-theme.html')
    await page.getByRole('button', { name: 'Expand message editor' }).click()
    const trigger = page.getByRole('button', { name: 'Collaboration Mode · Default' })
    await trigger.click()
    const panel = page.locator('[data-composer-picker="collaboration"]')
    await expect(panel).toBeVisible()
    const button = (await trigger.boundingBox())!
    await expect.poll(async () => (await panel.boundingBox())!.y).toBeGreaterThanOrEqual(button.y + button.height)
    const plan = panel.getByRole('button', { name: 'Plan' })
    await expect(plan).toBeInViewport({ ratio: 1 })
    await plan.click()
    await expect(page.getByRole('button', { name: 'Collaboration Mode · Plan' })).toBeVisible()
})

test('context is independent of effort and collaboration is directly selectable', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 660 })
    await page.goto('/e2e-fixtures/codex-fast-theme.html')
    const toolbar = page.getByTestId('composer-toolbar-items')
    const context = toolbar.getByRole('button', { name: 'Context details' })
    await expect(context).toHaveAccessibleDescription('Used: 90k (35%)')
    await context.click()
    const details = page.getByRole('dialog', { name: 'Context details' })
    await expect(details).toContainText('Remaining: 168k (65%)')
    const bounds = await details.boundingBox()
    expect(bounds!.y + bounds!.height).toBeLessThan((await page.getByTestId('composer-card').boundingBox())!.y)
    await page.keyboard.press('Escape')
    await toolbar.getByRole('button', { name: 'High' }).click()
    await page.getByRole('button', { name: 'Low', exact: true }).click()
    await expect(context).toHaveAccessibleDescription('Used: 90k (35%)')
    await expect(toolbar.getByRole('button', { name: 'Low' }).locator('circle')).toHaveCount(0)
    await page.getByRole('button', { name: 'Collaboration Mode · Default' }).click()
    const panel = page.locator('[data-composer-picker="collaboration"]')
    await expect(panel.locator('button')).toHaveCount(2)
    await panel.getByRole('button', { name: 'Plan' }).click()
    await expect(page.getByRole('button', { name: 'Collaboration Mode · Plan' })).toBeVisible()
    await toolbar.getByRole('button', { name: 'More tools' }).click()
    const menu = page.getByRole('dialog', { name: 'More tools' })
    await expect(menu.getByRole('button', { name: 'Scratchlist drawer' })).toHaveCount(0)
    await expect(menu.getByRole('button', { name: 'Expand message editor' })).toHaveCount(0)
    await menu.getByRole('button', { name: 'Settings' }).click()
    await expect(page.locator('[data-composer-picker="settings"]')).toBeVisible()
    await expect(page.locator('[data-composer-picker="settings"]')).not.toContainText('Collaboration Mode')
})
