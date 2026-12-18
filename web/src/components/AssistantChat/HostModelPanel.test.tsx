import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { CodexModelSummary, Session } from '@/types/api'
import { I18nProvider } from '@/lib/i18n-context'
import { ChatGlassProvider } from '@/components/ui/ChatGlassSurface'
import { ComposerPanelsProvider } from './ComposerPanels'
import { HostModelPanel, resolveHostSettings } from './HostModelPanel'
import { useTranslation } from '@/lib/use-translation'
import { StatusBar } from './StatusBar'

const models: CodexModelSummary[] = [
    { id: 'first', displayName: 'First', isDefault: false, defaultReasoningEffort: 'low' },
    { id: 'host-default', displayName: 'Mac Default', isDefault: true, defaultReasoningEffort: 'high' },
    { id: 'selected', displayName: 'Selected model', isDefault: false, defaultReasoningEffort: 'medium' },
]

type ModelState = Pick<Session, 'model' | 'modelReasoningEffort' | 'agentState' | 'serviceTier' | 'permissionMode'>
const history = { codexContextUsage: {
    model: 'last-model', contextSize: 42, source: 'rollout' as const, updatedAt: 100
} }

function TestPanel({ session, catalogue }: { session: ModelState; catalogue: CodexModelSummary[] }) {
    const { t } = useTranslation()
    return <HostModelPanel settings={resolveHostSettings(session, catalogue, t)} />
}

function view(session: ModelState, catalogue = models, host = true) {
    return (
        <I18nProvider>
            <ChatGlassProvider enabled>
                <ComposerPanelsProvider compact={false} hostControlsModel={host}>
                    <TestPanel session={session} catalogue={catalogue} />
                    <StatusBar active agentFlavor="codex" thinking={false} agentState={session.agentState}
                        modelReasoningEffort={session.modelReasoningEffort} />
                </ComposerPanelsProvider>
            </ChatGlassProvider>
        </I18nProvider>
    )
}

const details = () => screen.getByRole('region', { name: '模型与推理强度' })
const trigger = () => screen.getByTestId('host-model-trigger')

it('keeps history and catalog defaults separate from the current Windows host selection', () => {
    const t = ((key: string) => key) as ReturnType<typeof useTranslation>['t']
    const unreported = resolveHostSettings({ model: null, modelReasoningEffort: null, serviceTier: null, agentState: history }, models, t, true)
    expect(unreported.id).toBeUndefined()
    expect(unreported.effort).toBe('composer.unsynced')
    const selected = resolveHostSettings({
        model: 'selected', modelReasoningEffort: 'max', serviceTier: 'fast', agentState: history
    }, [{ ...models[2]!, serviceTiers: ['priority'] }], t, true)
    expect(selected).toMatchObject({ name: 'Selected model', effort: 'Max', fast: true, tier: 'misc.fastModeFast' })
})

describe('read-only Mac model details', () => {
    beforeEach(() => {
        localStorage.clear()
        localStorage.setItem('hapi-lang', 'zh-CN')
    })

    it('shows the explicit model and only its own default, then follows live changes', () => {
        const session = { model: 'selected', modelReasoningEffort: null, agentState: history, serviceTier: null }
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
        const automatic = { model: 'auto', modelReasoningEffort: null, agentState: null, serviceTier: null }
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

    it('uses the Mac report for Fast and permissions, even when the model advertises Fast by default', () => {
        const session: ModelState = { model: 'selected', modelReasoningEffort: null, agentState: null, serviceTier: null }
        const catalogue = [{ ...models[2]!, defaultServiceTier: 'fast' }]
        const { rerender } = render(view(session, catalogue))
        fireEvent.click(trigger())
        const value = (key: string) => within(details()).getByText(key).nextElementSibling
        expect(value('快速模式')).toHaveTextContent('Mac 暂未上报')
        expect(value('权限模式')).toHaveTextContent('Mac 暂未上报')
        rerender(view({ ...session, serviceTier: 'priority', permissionMode: 'read-only' }, catalogue))
        expect(value('快速模式')).toHaveTextContent('快速')
        expect(value('权限模式')).toHaveTextContent('只读')
        rerender(view({ ...session, serviceTier: 'standard', permissionMode: 'default' }, catalogue))
        expect(value('快速模式')).toHaveTextContent('标准')
        expect(value('权限模式')).toHaveTextContent('默认')
        expect(within(details()).queryByRole('button')).toBeNull()
    })
})
