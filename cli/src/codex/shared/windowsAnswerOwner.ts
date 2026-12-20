import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lstat, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'
import { codexQuestionRequestId, isDesktopQuestionAnswer, projectPathKey } from '@hapi/protocol'
import { DesktopAnswerRequestSchema } from '@hapi/protocol/schemas'
import { asyncQuestionReplies, asyncQuestionsForItem, questionAnswerText } from './asyncQuestions'
import { record } from './gateway'

const envelope = z
    .object({
        threadId: z.uuid(),
        cwd: z.string().min(1),
        expectedTurnId: z.string().min(1),
        question: DesktopAnswerRequestSchema,
        hash: z.string().regex(/^[a-f0-9]{64}$/)
    })
    .strict()
export type OwnerAnswer = z.infer<typeof envelope>
export type OwnerResult = 'absent' | 'stale' | 'steered' | 'unknown' | { queuedId: string }
type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>

export function makeOwnerDispatch(rpc: Rpc) {
    const dispatched = new Map<string, string>()
    const locked = new Map<string, Set<string>>()
    return async (input: unknown, connected: () => boolean = () => true): Promise<OwnerResult> => {
        const deadline = Date.now() + 6500
        const parsed = envelope.safeParse(input)
        if (!parsed.success) return 'stale'
        const { threadId, expectedTurnId, question, cwd, hash } = parsed.data
        const ids = Object.keys(question.answers).map((item) => codexQuestionRequestId(threadId, item))
        if (!ids.length || question.id !== ids[0] || (question.turnId && question.turnId !== expectedTurnId))
            return 'stale'
        const pending = locked.get(threadId)
        if (ids.some((id) => dispatched.get(id) === expectedTurnId || pending?.has(id))) return 'unknown'
        // Another question has the writer. This request has not sent any input,
        // so the reader can safely release its intent and allow a fresh attempt.
        if (pending) return 'stale'
        locked.set(threadId, new Set(ids))
        let attempted = false
        try {
            const head = record(record(await rpc('thread/read', { threadId, includeTurns: false })).thread)
            if (
                head.id !== threadId ||
                head.cwd !== cwd ||
                head.archived ||
                head.archivedAt ||
                head.ephemeral ||
                head.parentThreadId ||
                head.attachedToThreadId ||
                (head.threadSource != null && head.threadSource !== 'user') ||
                !['vscode', 'appServer', 'cli'].includes(String(head.source))
            )
                return 'stale'
            const status = record(head.status)
            if (status.type === 'notLoaded') return 'absent'
            const queue = record(await rpc('thread/queue/list', { threadId, limit: 1 }))
            if (!Array.isArray(queue.data) || queue.data.length || queue.nextCursor) return 'stale'
            const page = record(
                await rpc('thread/turns/list', { threadId, itemsView: 'full', sortDirection: 'desc', limit: 1 })
            )
            const last = record(Array.isArray(page.data) ? page.data[0] : null)
            if (last.id !== expectedTurnId || !Array.isArray(last.items)) return 'stale'
            const questions = last.items.flatMap((item) => asyncQuestionsForItem(threadId, item))
            const replies: Parameters<typeof questionAnswerText>[0] = []
            for (const id of ids) {
                const found = questions.filter((q) => q.id === id)
                if (found.length !== 1) return 'stale'
                const q = found[0]!
                const values = question.answers[q.questionItemId]?.answers
                if (!values || !isDesktopQuestionAnswer(values, q.options)) return 'stale'
                replies.push({ question: q, values })
            }
            const text = questionAnswerText(replies)
            if (createHash('sha256').update(text).digest('hex') !== hash) return 'stale'
            // A pending or accepted reply anywhere in this turn bars another send.
            for (const raw of last.items) {
                const item = record(raw)
                if (item.type !== 'userMessage' && item.type !== 'steeringUserMessage') continue
                const parts = item.content ?? item.input
                if (
                    Array.isArray(parts) &&
                    parts.some((part) => {
                        const t = record(part).text
                        return (
                            typeof t === 'string' &&
                            asyncQuestionReplies(t).some((r) =>
                                ids.includes(codexQuestionRequestId(threadId, r.questionItemId))
                            )
                        )
                    })
                )
                    return 'stale'
            }
            const idle = last.status === 'completed' && status.type === 'idle'
            if (
                (!idle && (last.status !== 'inProgress' || status.type !== 'active')) ||
                (Array.isArray(status.activeFlags) &&
                    status.activeFlags.some((v) => v === 'waitingOnApproval' || v === 'waitingOnUserInput'))
            )
                return 'stale'
            // The native owner, rather than the history reader, has the live turn.
            // expectedTurnId is checked again by Codex in the same operation as the steer.
            if (!connected() || Date.now() >= deadline) return 'stale'
            attempted = true
            for (const id of ids) dispatched.set(id, expectedTurnId)
            if (idle) {
                // The owning app-server applies the idle gate and wakes its own queue immediately.
                const clientUserMessageId = question.id + ':answer'
                const { queuedSubmission } = record(
                    await rpc('thread/queue/add', {
                        threadId,
                        clientUserMessageId,
                        input: [{ type: 'text', text }]
                    })
                )
                const row = record(queuedSubmission)
                return row.clientUserMessageId === clientUserMessageId && typeof row.id === 'string' && row.id
                    ? { queuedId: row.id }
                    : 'unknown'
            }
            const response = record(
                await rpc('turn/steer', {
                    threadId,
                    expectedTurnId,
                    clientUserMessageId: question.id + ':answer',
                    input: [{ type: 'text', text }]
                })
            )
            return response.turnId === expectedTurnId ? 'steered' : 'unknown'
        } catch {
            return attempted ? 'unknown' : 'stale'
        } finally {
            locked.delete(threadId)
        }
    }
}

// A per-login, per-profile private rendezvous. No generic RPC method, session
// list, chat history or credentials are available over this channel.
const secret = () => randomBytes(32).toString('hex')
const marker = z
    .object({ port: z.number().int().min(1).max(65535), key: z.string().regex(/^[0-9a-f]{64}$/) })
    .strict()
const proof = (key: string, data: string) => createHmac('sha256', key).update(data).digest('hex')
const equal = (a: string, b: string) => /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const host = '127.0.0.1'
const file = (profile: string, home: string, binary: string) =>
    join(
        profile,
        'windows-answers-' +
            createHash('sha256')
                .update(JSON.stringify([projectPathKey(home), projectPathKey(binary)]))
                .digest('hex') +
            '.json'
    )
function onLine(socket: Socket, callback: (line: string) => void) {
    let buf = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk: Buffer | string) => {
        buf += chunk
        if (buf.length > 128 * 1024) {
            socket.destroy()
            return
        }
        let n
        while ((n = buf.indexOf('\n')) !== -1) {
            const next = buf.slice(0, n)
            buf = buf.slice(n + 1)
            callback(next)
        }
    })
}

export async function serveWindowsAnswers(profile: string, home: string, binary: string, rpc: Rpc) {
    const filename = file(await realpath(profile), await realpath(home), await realpath(binary))
    const dispatch = makeOwnerDispatch(rpc)
    const key = secret()
    const connections = new Set<Socket>()
    const server = createServer((socket) => {
        if (socket.remoteAddress !== host || connections.size >= 8) {
            socket.destroy()
            return
        }
        connections.add(socket)
        socket.once('close', () => connections.delete(socket))
        socket.on('error', () => socket.destroy())
        socket.setTimeout(12_000, () => socket.destroy())
        const nonce = secret()
        const expires = Date.now() + 8500
        let stage = 0
        onLine(socket, (line) => {
            if (stage === 0 && /^[a-f0-9]{64}$/.test(line)) {
                stage = 1
                socket.write(nonce + proof(key, 'owner:' + line + nonce) + '\n')
            } else if (stage === 1 && equal(proof(key, 'submit:' + nonce + line.slice(64)), line.slice(0, 64))) {
                stage = 2
                let body: unknown
                try {
                    body = JSON.parse(line.slice(64))
                } catch {
                    socket.destroy()
                    return
                }
                void dispatch(
                    body,
                    () => !socket.destroyed && !socket.readableEnded && server.listening && Date.now() < expires
                ).then(
                    (result) =>
                        socket.end((typeof result === 'string' ? result : 'queued:' + result.queuedId) + '\n'),
                    () => socket.destroy()
                )
            } else socket.destroy()
        })
    })
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, host, resolve)
    })
    const addr = server.address()
    if (!addr || typeof addr === 'string') {
        server.close()
        throw new Error('No local answer endpoint')
    }
    const value = JSON.stringify({ port: addr.port, key })
    const temp = filename + '.' + secret().slice(0, 12)
    try {
        await writeFile(temp, value, { flag: 'wx', mode: 0o600 })
        await rename(temp, filename)
    } catch (e) {
        server.close()
        await unlink(temp).catch(() => {})
        throw e
    }
    return async () => {
        server.close()
        for (const c of connections) c.destroy()
        if ((await readFile(filename, 'utf8').catch(() => null)) === value) await unlink(filename).catch(() => {})
    }
}

export async function sendWindowsAnswer(
    profile: string,
    home: string,
    binary: string,
    payload: OwnerAnswer,
    authorize: () => Promise<void>
): Promise<OwnerResult> {
    let endpoint: z.infer<typeof marker>
    try {
        const path = file(await realpath(profile), await realpath(home), await realpath(binary))
        const info = await lstat(path)
        if (!info.isFile() || info.nlink !== 1 || info.size > 512) return 'stale'
        endpoint = marker.parse(JSON.parse(await readFile(path, 'utf8')))
    } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'stale'
    }
    const { port, key } = endpoint
    return new Promise<OwnerResult>((resolve) => {
        const socket = createConnection({ host, port })
        let phase: 'hello' | 'authorizing' | 'sent' | 'closed' = 'hello'
        const finish = (result: OwnerResult) => {
            if (phase === 'closed') return
            phase = 'closed'
            clearTimeout(timer)
            socket.destroy()
            resolve(result)
        }
        const fail = () => finish(phase === 'sent' ? 'unknown' : 'stale')
        const timer = setTimeout(fail, 10_000)
        socket.on('error', fail)
        socket.on('close', fail)
        const challenge = secret()
        socket.once('connect', () => socket.write(challenge + '\n'))
        onLine(socket, (line) => {
            if (phase === 'sent') {
                if (line === 'steered' || line === 'stale' || line === 'absent') finish(line)
                else if (line.startsWith('queued:') && z.uuid().safeParse(line.slice(7)).success)
                    finish({ queuedId: line.slice(7) })
                else finish('unknown')
                return
            }
            const nonce = line.slice(0, 64)
            if (
                phase !== 'hello' ||
                !/^[a-f0-9]{64}$/.test(nonce) ||
                !equal(proof(key, 'owner:' + challenge + nonce), line.slice(64))
            ) {
                fail()
                return
            }
            phase = 'authorizing'
            void authorize()
                .then(() => {
                    if (phase !== 'authorizing' || socket.destroyed) return
                    const body = JSON.stringify(payload)
                    phase = 'sent'
                    socket.write(proof(key, 'submit:' + nonce + body) + body + '\n')
                })
                .catch(fail)
        })
    })
}
