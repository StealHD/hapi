import { describe, expect, it, vi } from 'vitest'
import { assertWindowsProject, supportsWindowsControl, windowsDesktopPilot } from './windowsDesktop'
import { projectMessages, projectBinaryOrder } from './projectReader'

describe('Windows project controls', () => {
    it('does not activate for an ordinary CLI or a Mac runner', () => {
        vi.stubEnv('HAPI_WINDOWS_DESKTOP', '1')
        vi.stubEnv('HAPI_SENMORA_CLIENT_TAG', undefined)
        try { expect(windowsDesktopPilot()).toBe(false) } finally { vi.unstubAllEnvs() }
    })
    it('prefers the Store binary only for a pilot and keeps explicit overrides first', () => {
        const app = 'C:/Program Files/WindowsApps/App/app/resources/codex.exe'
        const custom = 'D:/test/cli.exe'
        expect(projectBinaryOrder(true, [app])).toEqual([app, 'codex'])
        expect(projectBinaryOrder(true, [app], custom)).toEqual([custom, app, 'codex'])
        expect(projectBinaryOrder(false, [app])).toEqual(['codex', app])
        expect(projectBinaryOrder(true, [])).toEqual(['codex'])
    })
    it('requires positive method evidence using only invalid IDs', async () => {
        const request = vi.fn(async () => { throw new Error('Invalid request: missing field input') })
        expect(await supportsWindowsControl({ request })).toBe(true)
        expect(request).toHaveBeenCalledWith('thread/resume', { threadId: '__hapi_invalid_thread__' })
        expect(request).toHaveBeenCalledWith('thread/queue/add', { threadId: '__hapi_invalid_thread__' })
        for (const message of ['method not found', 'Invalid request: unknown variant', 'permission denied', 'timed out', 'disconnected']) {
            request.mockRejectedValueOnce(new Error(message))
            expect(await supportsWindowsControl({ request })).toBe(false)
        }
    })
    it('does not confuse a successful malformed request with capability evidence', async () => {
        expect(await supportsWindowsControl({ request: async <T>() => ({} as T) })).toBe(false)
    })
    it('checks the selected project and rejects neighboring roots or a redirected junction', async () => {
        const projects = [{ id: 'project', name: 'Example', roots: ['D:\\中文 目录', 'e:\\work'] }]
        const identity = async (path: string) => path
        await assertWindowsProject('d:\\中文 目录', 'project', projects, identity)
        await assertWindowsProject('E:\\WORK\\nested', 'project', projects, identity)
        await expect(assertWindowsProject('e:\\work2', 'project', projects, identity)).rejects.toThrow()
        await expect(assertWindowsProject('e:\\work', 'other', projects, identity)).rejects.toThrow()
        await expect(assertWindowsProject('e:\\work\\link', 'project', projects, async p =>
            p.endsWith('link') ? 'e:\\private' : p)).rejects.toThrow()
    })
})

describe('portable Windows question history', () => {
    const questions = ['Where?', 'When?']
    const earlier = { items: [{ id: 'call', type: 'agentMessage', text: 'Pick two', delivery: 'async',
        questions: questions.map(title => ({ title })) }] }
    const answers = questions.map((question, i) => ({
        questionItemId: JSON.stringify(['request_user_input_async', 'call', i]),
        answer: ['Home', 'Friday\nAfter lunch'][i], question,
    }))
    const wrap = (items: unknown[]) => '<send_user_message_question_reply>\n' + JSON.stringify(items) + '\n</send_user_message_question_reply>'
    const reply = (text: string) => ({ items: [{ type: 'userMessage', content: [{ type: 'text', text }] }] })
    it('renders a batch and its note across the page boundary without leaking the previous page', () => {
        const response = reply(wrap(answers))
        const readable = { role: 'user', text: 'Where?\nHome\n\nWhen?\nFriday\nAfter lunch' }
        expect(projectMessages([response], 'thread', [earlier])).toEqual([readable])
        expect(projectMessages([earlier, response], 'thread')).toEqual([{ role: 'assistant', text: 'Pick two' }, readable])
        expect(projectMessages([earlier, response]).at(-1)?.text).toBe(wrap(answers))
    })
    it('preserves unrelated, duplicate, broken and mixed payloads as text', () => {
        for (const text of [wrap([answers[0], {}]), wrap([answers[0], answers[0]]),
            wrap([{ ...answers[0], question: 'different' }]), 'example ' + wrap(answers), '<send_user_message_question_reply>']) {
            expect(projectMessages([earlier, reply(text)], 'thread').at(-1)?.text).toBe(text)
        }
        expect(projectMessages([reply(wrap(answers))], 'thread')[0].text).toBe(wrap(answers))
    })
})
