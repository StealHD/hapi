import type { CodexContextUsage } from '@hapi/protocol/schemas';
import { record } from '../shared/gateway';

function tokens(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function modelName(value: unknown): string | undefined {
    return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,199}$/.test(value) ? value : undefined;
}

// Check every explicit binding. Rollout records without a thread ID inherit
// the verified session_meta. Live notifications require a matching outer ID.
export function belongsToRoot(value: Record<string, unknown>, threadId: string): boolean {
    const scope = record(value.scope);
    const thread = record(value.thread);
    return [value.threadId, value.thread_id, thread.id, thread.threadId, thread.thread_id, scope.threadId, scope.thread_id]
        .every(id => id == null || id === threadId)
        && [value.scopeRole, value.scope_role, scope.role].every(role => role == null || role === 'parent' || role === 'root')
        && !value.parentThreadId && !value.parent_thread_id && !scope.parentThreadId && !scope.parent_thread_id
        && value.isSidechain !== true && value.is_sidechain !== true;
}

export function codexContextUsage(threadId: string, raw: unknown, source: CodexContextUsage['source'],
    updatedAt: number, fallbackModel?: string): CodexContextUsage | undefined {
    const info = record(raw);
    const last = record(info.last ?? info.lastTokenUsage ?? info.last_token_usage);
    if (!belongsToRoot(info, threadId) || !belongsToRoot(last, threadId)) return;
    const explicit = tokens(info.contextTokens ?? info.context_tokens ?? last.contextTokens ?? last.context_tokens);
    const input = tokens(last.inputTokens ?? last.input_tokens);
    const output = tokens(last.outputTokens ?? last.output_tokens);
    const total = tokens(last.totalTokens ?? last.total_tokens);
    // Only the last request is a context snapshot. Both cache hits and
    // reasoning are subsets of these counts. Never read info.total*.
    const contextSize = explicit ?? total ?? (input === undefined ? undefined : tokens(input + (output ?? 0)));
    if (contextSize === undefined) return;
    const contextWindow = tokens(info.modelContextWindow ?? info.model_context_window);
    const cacheRead = tokens(last.cachedInputTokens ?? last.cached_input_tokens ?? last.cacheReadInputTokens ?? last.cache_read_input_tokens);
    const model = modelName(info.model ?? last.model ?? fallbackModel);
    const recomputed = explicit === undefined && input === 0 && output === 0
        && (contextSize > 0 || info.last_usage_includes_reasoning === true || info.lastUsageIncludesReasoning === true);
    return {
        contextSize, updatedAt, source: recomputed ? 'compaction' : source,
        ...(contextWindow ? { contextWindow } : {}),
        ...(cacheRead !== undefined && cacheRead <= (input ?? contextSize) && cacheRead <= contextSize ? { cacheRead } : {}),
        ...(model ? { model } : {})
    };
}
