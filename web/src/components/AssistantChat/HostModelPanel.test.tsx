import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CodexModelSummary, Session } from '@/types/api'
import { I18nProvider } from '@/lib/i18n-context'
import { ChatGlassProvider } from '@/components/ui/ChatGlassSurface'
import { ComposerPanelsProvider } from './ComposerPanels'
import { HostModelPanel } from './HostModelPanel'
import { StatusBar } from './StatusBar'

const models: CodexModelSummary[] = [
    { id: 'first', displayName: 'First', isDefault: false, defaultReasoningEffort: 'low' },
    { id: 'host-default', displayName: 'Mac Default', isDefault: true, defaultReasoningEffort: 'high' },
    { id: 'selected', displayName: 'Selected model', isDefault: false, defaultReasoningEffort: 'medium' },
]

type ModelState = Pick<Session, 'model' | 'modelReasoningEffort' | 'agentState'>
const history = { codexContextUsage: {
    model: 'last-model', contextSize: 42, source: 'rollout' as const, updatedAt: 100
} }

function view(session: ModelState, catalogue = models, host = true) {
    return (
        <I18nProvider>
            <ChatGlassProvider enabled>
                <ComposerPanelsProvider compact={false} hostControlsModel={host}>
                    <HostModelPanel session={session} models={catalogue} />
                    <StatusBar active agentFlavor="codex" thinking={false} agentState={session.agentState}
                        modelReasoningEffort={session.modelReasoningEffort} />
                </ComposerPanelsProvider>
            </ChatGlassProvider>
        </I18nProvider>
    )
}

const details = () => screen.getByRole('region', { name: '模型与推理强度' })
const trigger = () => screen.getByTestId('host-model-trigger')

describe('read-only Mac model details', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem('hapi-lang', 'zh-CN')
    })

    it('shows the explicit model and only its own default, then follows live changes', () => {
        const session = { model: 'selected', modelReasoningEffort: null, agentState: history }
        const { rerender } = render(view(session))
        expect(trigger()).toHaveAccessibleName('默认强度')
        expect(trigger()).toHaveAttribute('aria-expanded', 'false')
        fireEvent.click(trigger())
        expect(trigger()).toHaveAttribute('aria-controls', details().id)
        expect(details()).toHaveTextContent('Selected model')
        expect(details()).toHaveTextContent('selected')
        expect(details()).not.toHaveTextContent('last-model')
        expect(details()).toHaveTextContent('默认 · Medium')
        expect(within(details()).queryByRole('button')).toBeNull()
        rerender(view({ ...session, model: 'new-unlisted', modelReasoningEffort: 'xhigh' }))
        expect(details()).toHaveTextContent('new-unlisted')
        expect(details()).toHaveTextContent('XHigh')
        expect(details()).not.toHaveTextContent('Medium')
        fireEvent.click(trigger())
        expect(screen.queryByRole('region')).toBeNull()
        fireEvent.click(trigger())
        expect(details()).toBeVisible()
        rerender(view(session, models, false))
        expect(screen.queryByTestId('host-model-trigger')).toBeNull()
        expect(screen.queryByRole('region')).toBeNull()
    })

    it('distinguishes a previous report, the catalogue default and missing data', () => {
        const automatic = { model: 'auto', modelReasoningEffort: null, agentState: null }
        const { rerender } = render(view({ ...automatic, agentState: history }))
        fireEvent.click(trigger())
        expect(details()).toHaveTextContent('最近上报的模型')
        expect(details()).toHaveTextContent('last-model')
        expect(details()).not.toHaveTextContent('High')
        rerender(view(automatic))
        expect(details()).toHaveTextContent('默认模型')
        expect(details()).toHaveTextContent('Mac Default')
        expect(details()).toHaveTextContent('默认 · High')
        rerender(view(automatic, [models[0]!]))
        expect(details()).toHaveTextContent('Mac 暂未上报')
        expect(details()).not.toHaveTextContent('First')
        expect(details()).not.toHaveTextContent('Low')
    })
})
