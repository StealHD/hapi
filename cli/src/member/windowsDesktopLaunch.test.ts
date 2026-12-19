import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { confirmWindowsLaunch, followWindowsLaunch, isWindowsAdapterInvocation, windowsDesktopLaunchPlan, windowsOwnerMatches } from './windowsDesktopLaunch'

const name = 'OpenAI.Codex_26.1215.2850.0_x64__2p2nqsd0c76g0'
const root = 'C:\\Program Files\\WindowsApps\\' + name
const record = {
    name, root, running: 0, publisher: 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B',
    version: '26.1215.2850.0', family: 'OpenAI.Codex_2p2nqsd0c76g0', architecture: 'X64',
    signature: 'Store', status: 'Ok', development: false, integrity: true
}
const executable = 'D:\\测试 项目\\hapi.exe'
const home = 'D:\\中文 目录\\.codex'
const profile = 'C:\\Users\\Tester\\.hapi-senmora'
const source = {
    SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32',
    HAPI_API_URL: 'hidden', CLI_API_TOKEN: 'hidden', HAPI_HOME: 'hidden', HAPI_EXTRA_HEADERS_JSON: 'hidden',
    OpenAI_Api_Key: 'hidden', Codex_Cli_Path: 'hidden', NODE_OPTIONS: 'hidden', ELECTRON_RUN_AS_NODE: 'hidden'
}
function plan(changes = {}, binary = executable, directory = home) {
    return windowsDesktopLaunchPlan(JSON.stringify({ ...record, ...changes }), binary, profile, directory, source)
}

describe('opt-in Windows desktop launch', () => {
    it('binds the verified app, sibling CLI and standalone binary without leaking HAPI or process overrides', () => {
        const result = plan()
        expect(result.command).toBe(root + '\\app\\ChatGPT.exe')
        expect(result.env).toEqual({
            SystemRoot: source.SystemRoot, PATH: source.PATH,
            CODEX_CLI_PATH: executable, HAPI_WIN_ANSWER_BINARY: root + '\\app\\resources\\codex.exe',
            HAPI_WIN_ANSWER_LAUNCH: expect.stringMatching(/^[a-f0-9]{64}$/),
            HAPI_WIN_ANSWER_PROFILE: profile, CODEX_HOME: home, HAPI_WINDOWS_DESKTOP: '1'
        })
        expect(source.Codex_Cli_Path).toBe('hidden')
        expect(plan().env.HAPI_WIN_ANSWER_LAUNCH).not.toBe(result.env.HAPI_WIN_ANSWER_LAUNCH)
    })
    it.each([{ running: 1 }, { running: null }, { name: 'unsupported' }, { publisher: 'different' },
        { root: 'D:\\Temp\\' + name }, { root: 'C:\\Program Files\\WindowsApps\\other' }])(
        'refuses an existing instance or a mismatched package %j', changes => {
            expect(() => plan(changes)).toThrow()
        })
    it.each(['26.1215.2850.0', '26.1215.5372.0', '27.101.42.0'])('accepts a verified update %s and binds that exact install', version => {
        const folder = name.replace(record.version, version)
        const dir = root.replace(name, folder)
        const result = plan({ name: folder, root: dir, version })
        expect(result.env.HAPI_WIN_ANSWER_BINARY).toBe(dir + '\\app\\resources\\codex.exe')
        expect(isWindowsAdapterInvocation(executable, result.env.HAPI_WIN_ANSWER_BINARY, profile, profile,
            result.env.HAPI_WIN_ANSWER_LAUNCH)).toBe(true)
        const rows = [{ id: 8, parent: 7, image: executable, start: 900 },
            { id: 7, parent: 6, image: result.command, start: 800 }]
        expect(windowsOwnerMatches(JSON.stringify(rows), 8, 7, executable, result.command)).toBe(true)
        rows[1].image = result.command.replace(version, '20.7.3.1')
        expect(windowsOwnerMatches(JSON.stringify(rows), 8, 7, executable, result.command)).toBe(false)
    })
    it.each([{ version: '26.1215.5372.0' }, { family: 'OpenAI.Codex_other' }, { signature: 'Developer' },
        { development: true }, { development: undefined }, { architecture: 'Arm64' }, { integrity: false },
        { integrity: 'true' }, { status: 'Tampered' }, { root: root.replace('2850', '5372') },
        { name: name.replace('2850', '5372') }, { name: name + '.fake' }, { publisher: null },
        { root: root + '\\..\\' + name }])('rejects a mismatched or unverified installation %j', changes => {
        expect(() => plan(changes)).toThrow()
    })
    it.each(['1.0', '1.2.3.4.5', '1.2.65536.0', '26.1.beta.0', '01.02.03.04', '1.2.3.4_extra'])(
        'rejects malformed package identities %s', version => {
            const full = name.replace(record.version, version)
            expect(() => plan({ name: full, version, root: root.replace(name, full) })).toThrow()
        })
    it('rejects PATH search, network homes and recursive invocation', () => {
        expect(() => plan({}, 'hapi.exe')).toThrow()
        expect(() => plan({}, executable, '\\\\server\\home')).toThrow()
        expect(() => plan({}, root + '\\app\\resources\\codex.exe')).toThrow()
    })
})

const binary = root + '\\app\\resources\\codex.exe'
const command = root + '\\app\\ChatGPT.exe'
const nonce = '1a'.repeat(32)
describe('Windows launch identity', () => {
    it('only accepts a Store package path and exact current profile with a fresh nonce', () => {
        expect(isWindowsAdapterInvocation(executable, binary, profile, profile, nonce)).toBe(true)
        for (const path of [binary + '.bak', binary.replace('WindowsApps', 'WindowsApps\\nested'),
            binary.replace('resources', 'resources2'), binary.replace('26.1215', '26.99999'),
            binary.replace('app\\', 'app\\..\\app\\'), executable, '\\\\network\\codex.exe']) {
            expect(isWindowsAdapterInvocation(executable, path, profile, profile, nonce)).toBe(false)
        }
        expect(isWindowsAdapterInvocation(executable, binary, profile, profile + '2', nonce)).toBe(false)
        expect(isWindowsAdapterInvocation(executable, binary, profile, profile, '../bad')).toBe(false)
        expect(isWindowsAdapterInvocation(executable, binary, profile, profile, nonce.slice(1))).toBe(false)
    })
    it('requires the checked PID, image and a contiguous same-package parent chain without reused PIDs', () => {
        const child = { id: 7, parent: 6, start: 120, image: executable }
        const helper = { id: 6, parent: 5, start: 110, image: root + '\\app\\helper.exe' }
        const desktop = { id: 5, parent: 2, start: 100, image: command }
        const matches = (rows: unknown[]) => windowsOwnerMatches(JSON.stringify(rows), 7, 5, executable, command)
        expect(matches([child, helper, desktop])).toBe(true)
        expect(matches([{ ...child, parent: 5 }, desktop])).toBe(true)
        expect(matches([child, desktop])).toBe(false)
        expect(matches([child, helper, { ...desktop, id: 2 }])).toBe(false)
        expect(matches([{ ...child, image: binary }, helper, desktop])).toBe(false)
        expect(matches([child, { ...helper, image: root + '-old\\helper.exe' }, desktop])).toBe(false)
        expect(matches([child, { ...helper, start: 130 }, desktop])).toBe(false)
        expect(matches([child, helper, { ...desktop, image: binary }])).toBe(false)
    })
})

async function markerFixture() {
    const dir = await mkdtemp(join(tmpdir(), 'hapi-windows-handshake-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    const ready = join(dir, 'windows-owner-ready-' + nonce + '.json')
    const allow = join(dir, 'windows-owner-allow-' + nonce + '.txt')
    const up = join(dir, 'windows-owner-up-' + nonce + '.txt')
    await writeFile(join(dir, 'unrelated'), 'retained')
    return { dir, ready, allow, up }
}

describe('opt-in adapter handshake without running a desktop', () => {
    it.each(['7', '8'])('allows the validated adapter only and checks the final PID %s', async result => {
        const { dir, ready, allow, up } = await markerFixture()
        await writeFile(ready, JSON.stringify({ pid: 7, binary, home }))
        const verify = vi.fn(async () => true)
        const adapter = (async () => {
            for (let i = 0; i < 50; i++) {
                const approved = await readFile(allow, 'utf8').catch(() => undefined)
                if (approved) {
                    expect(approved).toBe('7')
                    await writeFile(up, result)
                    return
                }
                await delay(15)
            }
            throw new Error('missing allow marker')
        })()
        const check = confirmWindowsLaunch(dir, nonce, binary, home, () => true, verify, 1500)
        if (result === '7') await expect(check).resolves.toBeUndefined()
        else await expect(check).rejects.toThrow()
        await adapter
        expect(verify).toHaveBeenCalledWith(7, expect.any(Number))
        expect(await readdir(dir)).toEqual(['unrelated'])
    })
    it.each(['timeout', 'exited', 'home', 'binary', 'pid', 'chain', 'early-up', 'exists', 'missing-up'])(
        'fails closed and only cleans this handshake on %s', async reason => {
            const { dir, ready, allow, up } = await markerFixture()
            if (reason !== 'timeout') await writeFile(ready, JSON.stringify({
                pid: reason === 'pid' ? -1 : 7,
                binary: reason === 'binary' ? executable : binary,
                home: reason === 'home' ? profile : home
            }))
            if (reason === 'exists') await writeFile(allow, 'unchanged')
            if (reason === 'early-up') await writeFile(up, '7')
            const verify = vi.fn(async () => reason !== 'chain')
            await expect(confirmWindowsLaunch(dir, nonce, binary, home, () => reason !== 'exited', verify, 60)).rejects.toThrow()
            if (['timeout', 'exited', 'home', 'binary', 'pid'].includes(reason)) expect(verify).not.toHaveBeenCalled()
            if (reason === 'exists') expect(await readFile(allow, 'utf8')).toBe('unchanged')
            else expect(await readdir(dir)).toEqual(['unrelated'])
        })
})

describe('Windows desktop connection lifetime', () => {
    it('validates each replacement process and stops following the desktop when it closes', async () => {
        const { dir, ready, allow, up } = await markerFixture()
        const events: number[] = []
        let running = true
        const verify = vi.fn(async (pid: number) => [7, 11].includes(pid))
        const connect = async (pid: number) => {
            await writeFile(ready, JSON.stringify({ pid, binary, home }), { flag: 'wx' })
            for (let i = 0; i < 150; i++) {
                const approved = await readFile(allow, 'utf8').catch(() => undefined)
                if (approved) {
                    expect(approved).toBe(String(pid))
                    await writeFile(up, String(pid), { flag: 'wx' })
                    return
                }
                await delay(10)
            }
            throw new Error('no approval for verified replacement')
        }
        const task = followWindowsLaunch(dir, nonce, binary, home, () => running, verify,
            () => { events.push(verify.mock.calls.length) }, 20)
        try {
            await connect(7)
            await vi.waitFor(() => expect(events).toEqual([1]))
            await connect(11)
            await vi.waitFor(() => expect(events).toEqual([1, 2]))
        } finally {
            running = false
            await task
        }
        expect(verify.mock.calls.map(call => call[0])).toEqual([7, 11])
        expect(await readdir(dir)).toEqual(['unrelated'])
    })
    it('never reuses a verified process chain for an unrelated replacement', async () => {
        const { dir, ready, up, allow } = await markerFixture()
        await writeFile(ready, JSON.stringify({ pid: 7, binary, home }))
        const verify = vi.fn(async (pid: number) => pid === 7)
        const connected = vi.fn()
        const task = followWindowsLaunch(dir, nonce, binary, home, () => true, verify, connected, 20)
        await vi.waitFor(async () => expect(await readFile(allow, 'utf8')).toBe('7'))
        await writeFile(up, '7')
        await vi.waitFor(() => expect(connected).toHaveBeenCalledOnce())
        await writeFile(ready, JSON.stringify({ pid: 10, binary, home }), { flag: 'wx' })
        await expect(task).rejects.toThrow('未授权')
        expect(connected).toHaveBeenCalledOnce()
        expect(verify.mock.calls.map(call => call[0])).toEqual([7, 10])
        expect(await readdir(dir)).toEqual(['unrelated'])
    })
})
