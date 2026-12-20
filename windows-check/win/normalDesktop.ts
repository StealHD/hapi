import { createHash } from 'node:crypto'
import { codexQuestionRequestId } from '../../shared/src/permissions'
import { DesktopAnswerBodySchema, type AgentState } from '../../shared/src/schemas'

// Input comes from inspectWindowsPackage. Only use the package's verified CLI
// for reading and the isolated Runner. Never launch a desktop from this path.
export function runningDesktopCLI(installed: { running: number; binary: string }): string {
    if (!Number.isSafeInteger(installed.running) || installed.running < 1) throw Error('desktop not running')
    return installed.binary
}

const digest = (values: string[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex')

// The test asks for a single choice. Count a receipt only for the exact
// question and selection seen in a successful POST, never for a queue ACK.
// No text or answer hashes are written to the test report.
export class NativeReceipts {
    private readonly expected = new Map<string, { item: string; digest: string }>()
    private posts = 0

    constructor(private readonly thread: string) {}

    track(request: string, reply: string) {
        let parsed: unknown
        try { parsed = JSON.parse(reply) } catch { return }
        const body = DesktopAnswerBodySchema.safeParse(parsed)
        if (!body.success) return
        const entries = Object.entries(body.data.answers)
        if (codexQuestionRequestId(this.thread, entries[0][0]) !== request) return
        if (entries.some(([item]) => this.expected.has(codexQuestionRequestId(this.thread, item)))) return
        for (const [item, { answers }] of entries) {
            this.expected.set(codexQuestionRequestId(this.thread, item), { item, digest: digest(answers) })
        }
        this.posts++
    }

    matches(completed: AgentState['completedRequests'], posts: number) {
        if (!this.posts || this.posts !== posts || !completed) return false
        for (const [id, expected] of this.expected) {
            const receipt = completed[id]
            const answer = receipt?.answers?.[expected.item]
            if (receipt?.tool !== 'request_user_input' || receipt.toolCallId !== id || receipt.status !== 'resolved'
                || !answer || Array.isArray(answer) || !Array.isArray(answer.answers)
                || digest(answer.answers) !== expected.digest) return false
        }
        return true
    }
}
