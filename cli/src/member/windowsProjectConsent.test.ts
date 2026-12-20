import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { configureProjects, projectHomeKey, selectedProjectHome } from './projectPreferences'
import { validateWindowsSource, windowsDesktopPilot } from './windowsDesktop'

const input = vi.hoisted(() => ({ question: vi.fn(), close: vi.fn() }))
vi.mock('node:readline/promises', () => ({ createInterface: () => input }))
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const stdin = process.stdin
const stdout = process.stdout
const inTTY = Object.getOwnPropertyDescriptor(stdin, 'isTTY')
const outTTY = Object.getOwnPropertyDescriptor(stdout, 'isTTY')
let dir: string
let file: string
const token = 'member-example'
const hub = 'https://hub.invalid'
const account = createHash('sha256').update(JSON.stringify([hub, token])).digest('hex')
const setPlatform = (value: string) => Object.defineProperty(process, 'platform', { configurable: true, value })

describe('Windows member desktop consent', () => {
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'win-member-consent-'))
        file = join(dir, 'project-sync.json')
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({ cliApiToken: token }))
        writeFileSync(file, JSON.stringify({ directory: dir, account }))
        vi.stubEnv('HAPI_HOME', dir)
        vi.stubEnv('HAPI_SENMORA_CLIENT_TAG', 'client-v1.4.8')
        vi.stubEnv('HAPI_API_URL', hub)
        vi.stubEnv('HAPI_WINDOWS_DESKTOP', '1')
        setPlatform('win32')
        Object.defineProperty(stdin, 'isTTY', { configurable: true, value: true })
        Object.defineProperty(stdout, 'isTTY', { configurable: true, value: true })
        vi.spyOn(console, 'log').mockImplementation(() => {})
        input.question.mockReset()
    })
    afterEach(() => {
        Object.defineProperty(process, 'platform', platform)
        if (inTTY) Object.defineProperty(stdin, 'isTTY', inTTY)
        else Reflect.deleteProperty(stdin, 'isTTY')
        if (outTTY) Object.defineProperty(stdout, 'isTTY', outTTY)
        else Reflect.deleteProperty(stdout, 'isTTY')
        vi.restoreAllMocks()
        vi.unstubAllEnvs()
        rmSync(dir, { recursive: true, force: true })
    })
    it('keeps the original account and history read-only until an explicit local confirmation', async () => {
        const old = readFileSync(file)
        expect(selectedProjectHome(token)).toBe(dir)
        expect(windowsDesktopPilot(token)).toBe(false)
        input.question.mockResolvedValueOnce('n')
        await configureProjects(['enable', '--desktop'], dir)
        expect(readFileSync(file)).toEqual(old)
        expect(windowsDesktopPilot(token)).toBe(false)
        vi.stubEnv('HAPI_WINDOWS_DESKTOP', undefined)
        input.question.mockResolvedValueOnce('y')
        await configureProjects(['enable', '--desktop'], dir)
        const home = selectedProjectHome(token)!
        expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ directory: home, account, windowsDesktop: true })
        expect(windowsDesktopPilot(token, home)).toBe(true)
        expect(windowsDesktopPilot(token, home + '-other')).toBe(false)
        expect(windowsDesktopPilot('another')).toBe(false)
        const source = { home, binary: 'C:\\Apps\\codex.exe' }
        validateWindowsSource(source, token, projectHomeKey(home))
        vi.stubEnv('HAPI_API_URL', 'https://another.invalid')
        expect(windowsDesktopPilot(token)).toBe(false)
        vi.stubEnv('HAPI_API_URL', hub)
        input.question.mockResolvedValueOnce('y')
        await configureProjects(['enable', '--home', home], dir)
        expect(selectedProjectHome(token)).toBe(home)
        expect(() => validateWindowsSource(source, token, projectHomeKey(home))).toThrow()
        await configureProjects(['disable'], dir)
        expect(selectedProjectHome(token)).toBeNull()
    })
    it.each(['darwin', 'linux'])('does not change project permissions or offer Windows control on %s', async target => {
        setPlatform(target)
        writeFileSync(file, JSON.stringify({ account, directory: dir, windowsDesktop: true }))
        await expect(configureProjects(['enable', '--desktop'], dir)).rejects.toThrow('Usage')
        expect(windowsDesktopPilot(token)).toBe(false)
        expect(selectedProjectHome(token)).toBe(dir)
        expect(input.question).not.toHaveBeenCalled()
    })
})
