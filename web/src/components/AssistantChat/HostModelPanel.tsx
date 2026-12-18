import type { CodexModelSummary, Session } from '@/types/api'
import { getPermissionModeLabel, getPermissionModeTone, isPermissionModeAllowedForFlavor } from '@hapi/protocol'
import { useTranslation, type I18nContextValue } from '@/lib/use-translation'
import { ComposerGlass } from '@/components/ui/ChatGlassSurface'
import { useComposerPanels } from './ComposerPanels'
import { getEffectiveCodexServiceTier, isFastServiceTier } from './codexFastMode'
import { formatCodexReasoningEffortLabel } from './codexReasoningEffortOptions'

function explicitValue(value?: string | null) {
    const text = value?.trim()
    return text && !/^(auto|default)$/i.test(text) ? text : null
}

// A model from history can be older than the session setting. Label it as
// such and never promote the first catalogue entry to a reported selection.
export function resolveHostSettings(
    session: Pick<Session, 'model' | 'modelReasoningEffort' | 'agentState' | 'permissionMode' | 'serviceTier'>,
    models: readonly CodexModelSummary[],
    t: I18nContextValue['t'],
    windowsProject = false
) {
    const selected = explicitValue(session.model)
    const reported = explicitValue(session.agentState?.codexContextUsage?.model)
    const id = selected ?? (windowsProject ? undefined : reported ?? models.find(model => model.isDefault)?.id)
    const entry = models.find(model => model.id === id)
    const name = entry?.displayName.trim() || id
    const modelLabel = selected || !id ? t('misc.model')
        : reported ? t('composer.hostReportedModel') : t('composer.hostDefaultModel')
    const override = explicitValue(session.modelReasoningEffort)
    const preset = explicitValue(entry?.defaultReasoningEffort)
    const effort = override ? formatCodexReasoningEffortLabel(override)
        : windowsProject ? t('composer.unsynced')
            : preset ? t('composer.hostDefaultEffort', { effort: formatCodexReasoningEffortLabel(preset) })
            : t('newSession.model.default')
    // A catalogue advertises capabilities, not the Mac's active tier or
    // permissions. Never light the bolt or infer a mode from its defaults.
    const currentTier = windowsProject
        ? getEffectiveCodexServiceTier(session.serviceTier, selected, models, true) : session.serviceTier
    const fast = isFastServiceTier(currentTier)
    const missing = t('composer.hostUnreported')
    const mode = session.permissionMode && isPermissionModeAllowedForFlavor(session.permissionMode, 'codex')
        ? session.permissionMode : undefined
    return {
        id, name, modelLabel, effort, fast,
        tier: fast ? t('misc.fastModeFast') : currentTier === 'standard' ? t('misc.fastModeStandard') : missing,
        permission: !mode ? missing : mode === 'default' ? t('newSession.model.default')
            : mode === 'read-only' ? t('sessions.control.readOnly') : getPermissionModeLabel(mode),
        tone: mode && getPermissionModeTone(mode),
    }
}

export type HostSettings = ReturnType<typeof resolveHostSettings>

export function HostModelPanel({ settings }: { settings: HostSettings }) {
    const { t } = useTranslation()
    const panels = useComposerPanels()
    if (!panels?.hostControlsModel) return null
    const open = panels.modelOpen
    const closing = panels.closing === 'model'
    if (!open && !closing) return <section id={panels.modelId} hidden data-composer-panel="model" />
    const { name, id, modelLabel, effort, tier, permission } = settings
    const section = panels.modelSection
    const overview = section === 'effort'
    const title = overview ? t('composer.hostModelDetails') : section === 'model' ? modelLabel : t('misc.permissionMode')
    return (
        <section id={panels.modelId} data-composer-panel="model" data-open={open ? '' : undefined}
            aria-hidden={closing || undefined} inert={closing}
            aria-label={title} className="chat-host-model mx-auto w-full max-w-content">
            <ComposerGlass />
            <dl>
                {(overview || section === 'model') && <div>
                    <dt>{modelLabel}</dt>
                    <dd>
                        {name || id || t('composer.hostUnreported')}
                        {name && id && name.toLowerCase() !== id.toLowerCase() && <span>{id}</span>}
                    </dd>
                </div>}
                {overview && <div>
                    <dt>{t('misc.effort')}</dt>
                    <dd>{effort}</dd>
                </div>}
                {(overview || section === 'model') && <div>
                    <dt>{t('misc.fastMode')}</dt>
                    <dd>{tier}</dd>
                </div>}
                {(overview || section === 'permission') && <div>
                    <dt>{t('misc.permissionMode')}</dt>
                    <dd>{permission}</dd>
                </div>}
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
