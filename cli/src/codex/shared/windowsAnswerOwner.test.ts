import { it, expect, describe, vi } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeOwnerDispatch, sendWindowsAnswer, serveWindowsAnswers, type OwnerAnswer } from './windowsAnswerOwner'
import { asyncQuestionsForItem, questionAnswerText } from './asyncQuestions'

const id = randomUUID()
const item = {
    type: 'agentMessage',
    id: 'call_123',
    delivery: 'async',
    questions: [
        { title: 'Which?', options: ['Green', 'Blue'] },
        { title: 'When?', options: ['Later', 'Today'] }
    ]
}
const questions = asyncQuestionsForItem(id, item)
const q = questions[0]!
const cwd = 'C:\\owner\\test'
function input(batch = false): OwnerAnswer {
    const group = batch ? questions : [q]
    const replies = group.map((question) => ({ question, values: [question.options[0]!] }))
    return {
        threadId: id,
        expectedTurnId: 'active',
        cwd,
        question: {
            id: q.id,
            ...(batch ? { turnId: 'active' } : {}),
            answers: Object.fromEntries(
                replies.map(({ question, values }) => [question.questionItemId, { answers: values }])
            )
        },
        hash: createHash('sha256').update(questionAnswerText(replies)).digest('hex')
    }
}
function setup() {
    const head: Record<string, unknown> = {
        id,
        cwd,
        threadSource: 'user',
        source: 'vscode',
        status: { type: 'active', activeFlags: [] }
    }
    const turn = { id: 'active', status: 'inProgress', items: [item] as unknown[] }
    const queue: unknown[] = []
    const queuedId = randomUUID()
    const call = vi.fn(async (method: string, args: Record<string, unknown>): Promise<unknown> => {
        if (method === 'thread/read') return { thread: head }
        if (method === 'thread/turns/list') return { data: [turn] }
        if (method === 'thread/queue/list') return { data: queue }
        if (method === 'turn/steer') return { turnId: 'active' }
        if (method === 'thread/queue/add')
            return { queuedSubmission: { id: queuedId, clientUserMessageId: args.clientUserMessageId } }
        throw Error('unexpected RPC')
    })
    const mutations = () =>
        call.mock.calls.filter(([m]) => !['thread/read', 'thread/turns/list', 'thread/queue/list'].includes(m))
    return { call, dispatch: makeOwnerDispatch(call), mutations, head, turn, queue, queuedId }
}
describe('Windows answer delivery on the owning app-server', () => {
    it.each([false, true])('steers only the exact active turn, batch=%s', async (batch) => {
        const f = setup()
        const data = input(batch)
        expect(await f.dispatch(data)).toBe('steered')
        expect(f.mutations()).toEqual([
            [
                'turn/steer',
                expect.objectContaining({
                    expectedTurnId: 'active',
                    threadId: id,
                    clientUserMessageId: q.id + ':answer'
                })
            ]
        ])
        expect(await f.dispatch(input())).toBe('unknown')
        expect(f.mutations()).toHaveLength(1)
    })
    it('wakes the idle owner without sending input through the reader', async () => {
        const f = setup()
        f.head.status = { type: 'idle' }
        f.turn.status = 'completed'
        expect(await f.dispatch(input())).toEqual({ queuedId: f.queuedId })
        expect(f.mutations().map(([method]) => method)).toEqual(['thread/queue/add'])
    })
    it.each([
        'other thread',
        'wrong project',
        'expired',
        'approval',
        'temporary',
        'child',
        'interrupted',
        'queue',
        'wrong title',
        'duplicate title',
        'answered',
        'in flight',
        'wrong digest',
        'forged decision',
        'changed answer'
    ])('rejects %s without a write', async (reason) => {
        const f = setup()
        const data = input()
        if (reason === 'other thread') f.head.id = randomUUID()
        if (reason === 'wrong project') f.head.cwd = 'C:\\other'
        if (reason === 'expired') f.turn.id = 'next'
        if (reason === 'approval') f.head.status = { type: 'active', activeFlags: ['waitingOnApproval'] }
        if (reason === 'temporary') f.head.ephemeral = true
        if (reason === 'child') f.head.parentThreadId = randomUUID()
        if (reason === 'interrupted') f.turn.status = 'interrupted'
        if (reason === 'queue') f.queue.push({ id: 'different' })
        if (reason === 'wrong title')
            f.turn.items = [{ ...item, questions: [{ ...item.questions[0], title: 'changed' }] }]
        if (reason === 'duplicate title') f.turn.items.push(item)
        if (reason === 'answered' || reason === 'in flight')
            f.turn.items.push({
                type: reason === 'answered' ? 'userMessage' : 'steeringUserMessage',
                content: [{ type: 'text', text: questionAnswerText([{ question: q, values: ['Blue'] }]) }]
            })
        if (reason === 'wrong digest') data.hash = '0'.repeat(64)
        if (reason === 'forged decision') Object.assign(data.question, { approved: true })
        if (reason === 'changed answer') data.question.answers[q.questionItemId]!.answers = ['unknown']
        expect(await f.dispatch(data)).toBe('stale')
        expect(f.mutations()).toHaveLength(0)
    })
    it('does not send a late answer after a socket closes or the deadline passes', async () => {
        const closed = setup()
        expect(await closed.dispatch(input(), () => false)).toBe('stale')
        expect(closed.mutations()).toHaveLength(0)
        const delayed = setup()
        vi.useFakeTimers()
        try {
            const invoke = makeOwnerDispatch(async (m, p) => {
                vi.setSystemTime(Date.now() + 4000)
                return delayed.call(m, p)
            })
            expect(await invoke(input())).toBe('stale')
            expect(delayed.mutations()).toHaveLength(0)
        } finally {
            vi.useRealTimers()
        }
    })
    it('rejects a different question while the owner is busy without marking it as sent', async () => {
        const f = setup()
        const second = questions[1]!
        const values = [second.options[0]!]
        const other = {
            ...input(),
            question: { id: second.id, answers: { [second.questionItemId]: { answers: values } } },
            hash: createHash('sha256').update(questionAnswerText([{ question: second, values }])).digest('hex')
        }
        const first = f.dispatch(input())
        // A new connection races with the prior reader while its first RPC is pending.
        expect(await f.dispatch(other)).toBe('stale')
        expect(await first).toBe('steered')
        expect(f.mutations()).toHaveLength(1)
        expect(await f.dispatch(other)).toBe('steered')
        expect(await f.dispatch(other)).toBe('unknown')
        expect(f.mutations().map(([, params]) => params.clientUserMessageId))
            .toEqual([q.id + ':answer', second.id + ':answer'])
    })
    it('deduplicates simultaneous submissions and retains intent on lost reply', async () => {
        const f = setup()
        const invoke = makeOwnerDispatch(async (m, p) => {
            const ret = await f.call(m, p)
            if (m === 'turn/steer') throw new Error('ack lost')
            return ret
        })
        expect(await Promise.all([invoke(input()), invoke(input())])).toEqual(['unknown', 'unknown'])
        expect(await invoke(input())).toBe('unknown')
        expect(f.mutations()).toHaveLength(1)
    })
    it('round-trips only for this profile and binary, closes cleanly, and rechecks authorization', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'win-owner-'))
        const f = setup()
        const no = async () => {
            throw Error('revoked')
        }
        const ok = async () => {}
        const send = (check = ok, binary = process.execPath) => sendWindowsAnswer(dir, dir, binary, input(), check)
        try {
            expect(await send()).toBe('absent')
            const close = await serveWindowsAnswers(dir, dir, process.execPath, f.call)
            try {
                expect(await send(ok, dir)).toBe('absent')
                expect(await send(no)).toBe('stale')
                const path = join(dir, (await readdir(dir))[0]!)
                const original = await readFile(path, 'utf8')
                await writeFile(path, JSON.stringify({ ...JSON.parse(original), key: '0'.repeat(64) }))
                expect(await send()).toBe('stale')
                await writeFile(path, original)
                expect(f.call).not.toHaveBeenCalled()
                expect(await send()).toBe('steered')
                expect(f.mutations()).toHaveLength(1)
            } finally {
                await close()
            }
            expect(await readdir(dir)).toEqual([])
        } finally {
            await rm(dir, { force: true, recursive: true })
        }
    })
})

describe('Windows answer admission and recovery', () => {
    it.each(['steered', 'unknown', 'stale', 'absent', 'thrown'] as const)(
        'never queues a second copy on %s',
        async (result) => {
            const { DesktopAnswers } = await import('./desktopAnswers')
            const { SharedCodexAsyncQuestions } = await import('./asyncQuestions')
            const { SharedCodexQueue } = await import('./queue')
            const path = await mkdtemp(join(tmpdir(), 'owner-ledger-'))
            try {
                const client = {
                    request: vi.fn(async (method: string) => {
                        if (method === 'thread/queue/list') return { data: [] }
                        throw new Error('unexpected ' + method)
                    })
                } as unknown as ConstructorParameters<typeof SharedCodexQueue>[0]
                const session = {
                    updateAgentState: vi.fn(),
                    sendAgentMessage: vi.fn(),
                    getMetadata: () => ({ codexSessionId: id })
                } as unknown as ConstructorParameters<typeof SharedCodexAsyncQuestions>[0]
                const dispatch = vi.fn(async () => {
                    if (result === 'thrown') throw new Error('connection lost')
                    return result
                })
                const make = async () => {
                    const queue = new SharedCodexQueue(
                        client,
                        id,
                        join(path, 'ledger.json'),
                        vi.fn(),
                        vi.fn(),
                        undefined,
                        undefined,
                        'windows'
                    )
                    await queue.load()
                    const questions = new SharedCodexAsyncQuestions(session, vi.fn(), undefined)
                    const thread = {
                        id,
                        cwd,
                        turns: [
                            {
                                id: 'active',
                                status: 'interrupted',
                                completedAt: null,
                                durationMs: null,
                                items: [item]
                            }
                        ]
                    }
                    questions.history(id, thread)
                    questions.observeItem(id, item, 'active')
                    const service = new DesktopAnswers({
                        queue,
                        client,
                        questions,
                        read: async () => thread,
                        assertActive: () => {},
                        direct: vi.fn(),
                        ownsThread: () => false,
                        windowsWriter: {
                            check: async () => true,
                            received: vi.fn(),
                            acquire: async () => 'busy',
                            dispatch
                        }
                    })
                    await service.sync()
                    return { service, queue }
                }
                const { service, queue } = await make()
                if (result === 'stale' || result === 'absent') {
                    await expect(service.submit(input().question)).rejects.toMatchObject({
                        code: 'desktop_control_unavailable'
                    })
                    expect(queue.hasAnswers).toBe(false)
                } else {
                    await expect(service.submit(input().question)).resolves.toMatchObject({
                        status: result === 'steered' ? 'sending' : 'unconfirmed'
                    })
                    expect(queue.hasAnswers).toBe(true)
                    const { service: reopened } = await make()
                    await expect(reopened.submit(input().question)).resolves.toMatchObject({
                        status: result === 'steered' ? 'sending' : 'unconfirmed'
                    })
                    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 9000)
                    try {
                        await reopened.sync()
                        await expect(reopened.submit(input().question)).resolves.toMatchObject({ status: 'unconfirmed' })
                    } finally {
                        now.mockRestore()
                    }
                }
                expect(dispatch).toHaveBeenCalledOnce()
                expect(vi.mocked(client.request).mock.calls.every(([m]) => m === 'thread/queue/list')).toBe(true)
            } finally {
                await rm(path, { recursive: true, force: true })
            }
        }
    )
})
