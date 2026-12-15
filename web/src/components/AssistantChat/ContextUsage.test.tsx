import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SessionPatchSchema } from '@hapi/protocol/schemas'
import { I18nProvider } from '@/lib/i18n-context'
import { applySessionDetailPatch, preserveNewerAgentState } from '@/lib/sessionPatch'
import type { Session } from '@/types/api'
import { ContextUsageButton, sessionContextUsage } from './ContextUsage'

describe('root context in session state', () => {
    it('keeps the latest SSE reading across message pages and stale REST or SSE responses', () => {
        const old = { agentState: {}, agentStateVersion: 4 } as Session
        const reading = { contextSize: 90_000, contextWindow: 258_400, cacheRead: 82_500,
            source: 'rollout' as const, model: 'gpt-test', updatedAt: 42 }
        const patch = SessionPatchSchema.parse({ agentState: { version: 5, value: {
            codexContextUsage: { ...reading, path: '/private/rollout.jsonl', total: 10_000_000 }
        } } })
        const next = applySessionDetailPatch(old, patch)!
        const cumulative = { inputTokens: 1_000_000, outputTokens: 5000, cacheCreation: 0,
            cacheRead: 200, contextSize: 1_000_000, contextWindow: null, model: null, timestamp: 99 }
        expect(sessionContextUsage('codex', next.agentState, cumulative)).toEqual(reading)
        expect(sessionContextUsage('codex', next.agentState, null)).toEqual(reading)
        expect(sessionContextUsage('codex', {}, cumulative)).toBeUndefined()
        expect(sessionContextUsage('codex', { codexContextUsage: null }, cumulative)).toBeNull()
        expect(sessionContextUsage('claude', next.agentState, cumulative)).toEqual(cumulative)
        expect(applySessionDetailPatch(next, { agentState: { version: 4, value: {} } })).toBeNull()
        expect(preserveNewerAgentState(next, old).agentState?.codexContextUsage).toEqual(reading)
    })

    it('shows the source, measured zero cache, window estimate and explicit missing state', async () => {
        localStorage.setItem('hapi-lang', 'zh-CN')
        const { rerender } = render(<I18nProvider>
            <ContextUsageButton agentFlavor="codex" contextSize={75_000} contextCacheRead={0} contextSource="rollout" />
        </I18nProvider>)
        const button = screen.getByRole('button', { name: '上下文详情' })
        fireEvent.click(button)
        expect(await screen.findByText('Codex 历史记录')).toBeInTheDocument()
        expect(screen.getByText('窗口：估算 248k')).toBeInTheDocument()
        expect(screen.getByText('缓存：0')).toBeInTheDocument()
        rerender(<I18nProvider>
            <ContextUsageButton agentFlavor="codex" contextSize={70} contextWindow={100} contextSource="live" />
        </I18nProvider>)
        expect(screen.getByText('Codex 实时上报')).toBeInTheDocument()
        expect(screen.getByText('窗口：100')).toBeInTheDocument()
        expect(button).toHaveClass('text-[var(--app-badge-warning-text)]')
        rerender(<I18nProvider>
            <ContextUsageButton agentFlavor="codex" contextSize={90} contextWindow={100} contextSource="compaction" />
        </I18nProvider>)
        expect(screen.getByText('Codex 压缩后估算')).toBeInTheDocument()
        expect(button).toHaveClass('text-[var(--app-badge-error-text)]')
        expect(screen.getByText('剩余：10（10%）')).toBeInTheDocument()
        rerender(<I18nProvider><ContextUsageButton agentFlavor="codex" /></I18nProvider>)
        expect(screen.getByText('暂未上报上下文用量')).toBeInTheDocument()
        expect(screen.queryByText(/窗口：/)).toBeNull()
        expect(button.querySelector('circle[pathLength]')).toBeNull()
    })
})
