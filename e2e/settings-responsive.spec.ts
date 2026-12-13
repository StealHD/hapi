import { expect, test } from '@playwright/test'

const fixture = '/e2e-fixtures/settings-fixture.html'

test.describe('settings responsive layout', () => {
    test('mobile drills from the category hub into a full-width detail page', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(fixture)

        await expect(page.getByText('Choose a category to adjust Inkite to your workflow.')).toBeVisible()
        await expect(page.getByRole('button', { name: /Display/ })).toBeVisible()
        await expect(page.locator('aside')).toBeHidden()

        await page.getByRole('button', { name: /Display/ }).click()

        await expect(page.locator('header').getByRole('heading', { name: 'Display' })).toBeVisible()
        await expect(page.getByText('Appearance, typography, and session list preferences.')).toBeVisible()
        await expect(page.getByText('Choose a category to adjust Inkite to your workflow.')).toBeHidden()
        await expect(page.getByRole('listbox')).toHaveCount(0)
    })

    test('changing appearance resets the glass palette and keeps focus on the selected mode', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'light' })
        await page.setViewportSize({ width: 390, height: 844 })
        await page.goto(fixture)
        await page.getByRole('button', { name: /Display/ }).click()

        const appearance = page.getByRole('radiogroup', { name: 'Appearance mode' })
        const dark = appearance.getByRole('radio', { name: 'Dark', exact: true })
        await dark.click()

        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
        await expect(appearance).not.toHaveAttribute('data-glass-moving', '')
        await expect(dark).toBeChecked()
        await expect(dark).toBeFocused()
        await expect(dark).toHaveCSS('color', 'rgb(50, 145, 255)')
        await expect(dark.locator('.app-glass-selection')).toHaveCSS('opacity', '1')
    })

    test('theme and type previews follow the selection on a narrow screen with large text', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'light' })
        await page.setViewportSize({ width: 320, height: 844 })
        await page.goto(fixture)
        await page.getByRole('button', { name: /Display/ }).click()
        const nord = page.locator('.settings-theme-option').filter({ hasText: 'Nord' })
        const preview = nord.locator('.settings-theme-preview')
        await expect(preview).toHaveCSS('background-color', 'rgb(236, 239, 244)')
        await page.getByRole('radio', { name: 'Dark', exact: true }).click()
        await expect(preview).toHaveCSS('background-color', 'rgb(46, 52, 64)')
        await nord.click()
        await expect(nord.getByRole('radio')).toBeChecked()

        await page.evaluate(() => document.documentElement.style.setProperty('--app-font-scale', '1.25'))
        await expect(page.locator('.settings-size-preview > span')).toHaveCSS('font-size', '20px')
        const options = page.locator('.settings-theme-option, .settings-size-options label, .settings-segments [role=radio]')
        expect(await options.evaluateAll(items => items.filter(item => item.scrollWidth > item.clientWidth + 1).map(item => item.textContent))).toEqual([])
        await page.getByText('110%', { exact: true }).click()
        await expect(page.locator('.settings-size-preview > span')).toHaveCSS('font-size', '17.6px')
        await page.getByText('17px', { exact: true }).click()
        await expect(page.locator('.settings-size-preview code')).toHaveCSS('font-size', '17px')
    })

    test('desktop keeps navigation visible and renders Display as the default detail', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 })
        await page.goto(fixture)

        const desktopNav = page.locator('aside nav')
        await expect(desktopNav).toBeVisible()
        await expect(desktopNav.getByRole('button', { name: 'Display' })).toHaveAttribute('aria-current', 'page')
        await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible()
        await expect(page.getByText('Appearance, typography, and session list preferences.')).toBeVisible()
        await expect(page.getByText('Choose a category to adjust Inkite to your workflow.')).toBeHidden()

        const appBadgeToggle = page.getByRole('checkbox', { name: 'Taskbar unread badge' })
        await expect(appBadgeToggle).not.toBeChecked()
        await appBadgeToggle.locator('xpath=..').click()
        await expect(appBadgeToggle).toBeChecked()
        await page.reload()
        await expect(page.getByRole('checkbox', { name: 'Taskbar unread badge' })).toBeChecked()

        await page.setViewportSize({ width: 390, height: 844 })
        await expect(page.getByText('Choose a category to adjust Inkite to your workflow.')).toBeVisible()
        await expect(page.locator('aside')).toBeHidden()
    })
})
