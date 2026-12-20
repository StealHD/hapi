import { expect, test } from 'bun:test'
import { codexQuestionRequestId } from '../../shared/src/permissions'
import { NativeReceipts, runningDesktopCLI } from './normalDesktop'

test('continues with the verified CLI while the existing desktop is open', () => {
    const binary = 'C:\\WindowsApps\\test\\app\\resources\\codex.exe'
    for (const running of [1, 3]) expect(runningDesktopCLI({ binary, running })).toBe(binary)
    for (const running of [0, -1, NaN, 1.5]) expect(() => runningDesktopCLI({ binary, running })).toThrow()
})

const thread = '5dacb4f8-bb55-4c18-b303-458f976400ce'
const request = (item: string) => codexQuestionRequestId(thread, item)
const choice = (value: string) => ({ answers: [value] })
const post = JSON.stringify({ answers: { a: choice('绿色') } })
const resolved = (item: string, value = '绿色') => ({
    tool: 'request_user_input', toolCallId: request(item), arguments: { isBlocking: false },
    status: 'resolved' as const, answers: { [item]: choice(value) }
})
const receipt = { [request('a')]: resolved('a') }

test('queued, canceled and mismatched answer content cannot confirm a mobile selection', () => {
    const receipts = new NativeReceipts(thread)
    expect(receipts.matches(receipt, 0)).toBe(false)
    receipts.track(request('a'), post)
    expect(receipts.matches({}, 1)).toBe(false)
    expect(receipts.matches({ [request('a')]: { ...resolved('a'), status: 'canceled' } }, 1)).toBe(false)
    expect(receipts.matches({ [request('a')]: resolved('b') }, 1)).toBe(false)
    expect(receipts.matches({ [request('a')]: resolved('a', '蓝色') }, 1)).toBe(false)
    expect(receipts.matches(receipt, 1)).toBe(true)
    receipts.track(request('a'), post)
    expect(receipts.matches(receipt, 2)).toBe(false)
})

test('another thread or a rejected POST cannot claim a matching native receipt', () => {
    const receipts = new NativeReceipts(thread)
    receipts.track(codexQuestionRequestId('other', 'a'), post)
    receipts.track(request('a'), 'unexpected response')
    expect(receipts.matches(receipt, 1)).toBe(false)
})

test('each posted question, including a batch, needs its own matching native answer', () => {
    const receipts = new NativeReceipts(thread)
    receipts.track(request('a'), JSON.stringify({ turnId: 't', answers: { a: choice('绿色'), b: choice('蓝色') } }))
    expect(receipts.matches(receipt, 1)).toBe(false)
    const batch = { ...receipt, [request('b')]: resolved('b', '蓝色') }
    expect(receipts.matches(batch, 1)).toBe(true)
    receipts.track(request('c'), JSON.stringify({ answers: { c: choice('绿色') } }))
    expect(receipts.matches(batch, 2)).toBe(false)
    expect(receipts.matches({ ...batch, [request('c')]: resolved('c') }, 2)).toBe(true)
})
