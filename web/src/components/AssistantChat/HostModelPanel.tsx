import type { CodexModelSummary, Session } from '@/types/api'
import { useTranslation } from '@/lib/use-translation'
import { ComposerGlass } from '@/components/ui/ChatGlassSurface'
import { useComposerPanels } from './ComposerPanels'
import { formatCodexReasoningEffortLabel } from './codexReasoningEffortOptions'

function explicitValue(value?: string | null) {
    const text = value?.trim()
    return text && !/^(auto|default)$/i.test(text) ? text : null
}

// A model from history can be older than the session setting. Label it as
// such and never promote the first catalogue entry to a reported selection.
export function HostModelPanel({ session, models }: {
    session: Pick<Session, 'model' | 'modelReasoningEffort' | 'agentState'>
    models: readonly CodexModelSummary[]
}) {
    const { t } = useTranslation()
    const panels = useComposerPanels()
    if (!panels?.hostControlsModel) return null
    const open = panels.modelOpen
    const closing = panels.closing === 'model'
    if (!open && !closing) return <section id={panels.modelId} hidden data-composer-panel="model" />
    const selected = explicitValue(session.model)
    const reported = explicitValue(session.agentState?.codexContextUsage?.model)
    const id = selected ?? reported ?? models.find(model => model.isDefault)?.id
    const entry = models.find(model => model.id === id)
    const name = entry?.displayName.trim()
    const modelLabel = selected || !id ? t('misc.model')
        : reported ? t('composer.hostReportedModel') : t('composer.hostDefaultModel')
    const override = explicitValue(session.modelReasoningEffort)
    const preset = explicitValue(entry?.defaultReasoningEffort)
    const effort = override ? formatCodexReasoningEffortLabel(override)
        : preset ? t('composer.hostDefaultEffort', { effort: formatCodexReasoningEffortLabel(preset) })
            : t('newSession.model.default')
    return (
        <section id={panels.modelId} data-composer-panel="model" data-open={open ? '' : undefined}
            aria-hidden={closing || undefined} inert={closing}
            aria-label={t('composer.hostModelDetails')} className="chat-host-model mx-auto w-full max-w-content">
            <ComposerGlass />
            <dl>
                <div>
                    <dt>{modelLabel}</dt>
                    <dd>
                        {name || id || t('composer.hostUnreported')}
                        {name && id && name.toLowerCase() !== id.toLowerCase() && <span>{id}</span>}
                    </dd>
                </div>
                <div>
                    <dt>{t('misc.effort')}</dt>
                    <dd>{effort}</dd>
                </div>
            </dl>
            <p>
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" stroke="currentColor"
                    fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4" y="10" width="16" height="11" rx="3" /><path d="M7 10V7a5 5 0 1 1 10 0v3" />
                </svg>
                {t('composer.settingsOnMac')}
            </p>
        </section>
    )
}
