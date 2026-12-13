// Run after bun run build:web. This creates a disposable Hub, never uses the operator's account.
import { chromium, webkit } from 'playwright'
import { randomBytes, createHmac } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '../..')
const main = join(root, 'hub/src/index.ts')
function otp(seed, delta) {
    const bits = [...seed].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('')
    const key = Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)))
    const counter = Buffer.alloc(8)
    counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + delta))
    const bytes = createHmac('sha1', key).update(counter).digest()
    return String((bytes.readUInt32BE(bytes[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0')
}

async function exercise(browserType, options) {
    const browser = await browserType.launch(options)
    const home = mkdtempSync(join(tmpdir(), 'mfa-browser-'))
    const listener = createServer().listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const port = String(listener.address().port)
    listener.close()
    const url = 'http://127.0.0.1:' + port
    const key = randomBytes(32).toString('base64url')
    const env = {
        PATH: process.env.PATH, HOME: home, HAPI_HOME: home, HAPI_LISTEN_HOST: '127.0.0.1',
        HAPI_LISTEN_PORT: port, HAPI_PUBLIC_URL: url, HAPI_OWNER_KEY_HASH_ONLY: '1', CLI_API_TOKEN: key
    }
    const hub = spawn('bun', [main], { env, cwd: root, stdio: 'ignore' })
    const name = browserType.name()
    let stage = 'startup'
    const pageErrors = []
    try {
        for (let i = 0; i < 100; i++) {
            if (await fetch(url + '/health').then(r => r.ok).catch(() => false)) break
            await delay(100)
        }
        const activation = JSON.parse(execFileSync('bun', [main, 'mfa', 'activation'], { env, cwd: root, encoding: 'utf8' }))
        const open = async () => {
            const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
            page.setDefaultTimeout(12000)
            page.on('pageerror', e => pageErrors.push([stage, (e.name+' '+e.message).replace(/\?.*?(?: |$)/g, ' ').slice(0,135)]))
            await page.goto(url, { waitUntil: 'domcontentloaded' })
            return page
        }
        const click = (page, label) => page.getByRole('button', { name: label, exact: true }).click()
        async function security(page) {
            await page.waitForLoadState('load')
            await delay(500)
            const refreshed = page.waitForResponse(r => r.url() === url + '/api/auth/device/refresh' && r.ok())
            await page.goto(url + '/settings/security')
            await refreshed
            await page.getByText('已开启', { exact: true }).first().waitFor()
            await page.getByText('在线', { exact: true }).first().waitFor()
            assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('hapi_access_token::'))), false)
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
        }
        stage = 'setup'
        const first = await open()
        await click(first, '绑定或恢复手机验证器')
        await first.locator('input[type=password]').nth(0).fill(key)
        await first.locator('input[type=password]').nth(1).fill(activation.activationCode)
        await click(first, '继续')
        await first.locator('form img').waitFor()
        const seed = (await first.locator('form code').textContent()).trim()
        await first.locator('input[autocomplete=one-time-code]').fill(otp(seed, -1))
        await click(first, '验证')
        stage = 'recovery'
        const codes = await first.locator('form pre').textContent()
        assert.equal(codes.trim().split('\n').length, 10)
        await first.getByRole('checkbox').check()
        await first.locator('input[maxlength="64"]').fill('我的手机')
        const enabled = first.waitForResponse(r => r.url().endsWith('/mfa/enable') && r.ok())
        await click(first, '启用并信任此设备')
        await enabled
        await first.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('hapi_device::')))
        stage = 'signed refresh'
        await security(first)
        if (process.env.MFA_SCREENSHOTS) await first.screenshot({ path: join(process.env.MFA_SCREENSHOTS, name + '-settings.png') })
        stage = 'new device'
        const second = await open()
        await second.locator('input[type=password]').fill(key)
        await click(second, '登录')
        await second.locator('input[autocomplete=one-time-code]').waitFor()
        assert.equal(await second.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('hapi_device::'))), false)
        if (process.env.MFA_SCREENSHOTS) await second.screenshot({ path: join(process.env.MFA_SCREENSHOTS, name + '-login.png') })
        await second.locator('input[maxlength="64"]').fill('备用浏览器')
        await second.locator('input[autocomplete=one-time-code]').fill(otp(seed, 0))
        await click(second, '验证并登录')
        await second.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('hapi_device::')))
        await security(second)
        stage = 'revoke'
        await delay(500)
        await first.reload()
        await first.getByText('备用浏览器', { exact: true }).waitFor()
        await click(first, '撤销其他所有设备')
        await first.locator('input[autocomplete=one-time-code]').fill(otp(seed, 1))
        const revoked = first.waitForResponse(r => r.url().endsWith('/security/revoke') && r.ok())
        await first.locator('[role=dialog] button[type=submit], [role=dialog] form button').last().click()
        await revoked
        // A live tab must be signed out by the Hub without user navigation.
        await second.locator('input[type=password]').first().waitFor()
        await second.reload()
        await second.locator('input[type=password]').first().waitFor()
        await security(first)
        assert.deepEqual(pageErrors, [])
        console.log(name, 'PASS: enrollment, no persistent key, 2 browser contexts, signed reload and revocation')
    } catch (e) {
        // Do not log browser traces, filled values, QR codes or recovery codes.
        console.error(name, stage, e.name, pageErrors)
        for (const page of browser.contexts().flatMap(c => c.pages())) {
            console.error(new URL(page.url()).pathname, await page.locator('button').allTextContents().catch(() => []),
                await page.getByRole('alert').allTextContents().catch(() => []))
        }
        throw new Error('MFA browser check failed at ' + stage)
    } finally {
        await browser.close()
        if (hub.exitCode === null && hub.signalCode === null) {
            const closed = once(hub, 'exit')
            hub.kill()
            await closed
        }
        rmSync(home, { recursive: true, force: true })
    }
}

await exercise(chromium, { channel: process.env.PLAYWRIGHT_CHANNEL ?? 'chrome' })
await exercise(webkit, {})
