import { getCodexCollaborationModeOptions, type CodexCollaborationMode } from '@hapi/protocol'
import { useTranslation } from '@/lib/use-translation'
import type { AgentType } from './types'
import { SessionPicker } from './SessionPicker'

export function CollaborationModeSelector(props: {
    agent: AgentType
    value: CodexCollaborationMode
    isDisabled: boolean
    onChange: (value: CodexCollaborationMode) => void
}) {
    const { t } = useTranslation()

    if (props.agent !== 'codex') {
        return null
    }

    return (
        <div className="flex flex-col gap-1.5 px-3 py-3">
            <label className="text-xs font-medium text-[var(--app-hint)]">
                {t('newSession.collaborationMode')}{' '}
                <span className="font-normal">({t('newSession.model.optional')})</span>
            </label>
            <SessionPicker
                label={t('newSession.collaborationMode')}
                value={props.value}
                options={getCodexCollaborationModeOptions().map(({ mode, label }) => ({ value: mode, label }))}
                disabled={props.isDisabled}
                onChange={value => props.onChange(value as CodexCollaborationMode)}
            />
        </div>
    )
}
