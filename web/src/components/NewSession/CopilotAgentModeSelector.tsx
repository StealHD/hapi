import { SessionPicker } from './SessionPicker'
import { getCopilotAgentModeOptions, type CopilotAgentMode } from '@hapi/protocol'
import { useTranslation } from '@/lib/use-translation'
import type { AgentType } from './types'

export function CopilotAgentModeSelector(props: {
    agent: AgentType
    value: CopilotAgentMode
    isDisabled: boolean
    onChange: (value: CopilotAgentMode) => void
}) {
    const { t } = useTranslation()

    if (props.agent !== 'copilot') {
        return null
    }

    return (
        <div className="flex flex-col gap-1.5 px-3 py-3">
            <label className="text-xs font-medium text-[var(--app-hint)]">
                {t('newSession.copilotAgentMode')}
            </label>
            <SessionPicker
                label={t('newSession.copilotAgentMode')}
                value={props.value}
                options={getCopilotAgentModeOptions().map(({ mode, label }) => ({ value: mode, label }))}
                disabled={props.isDisabled}
                onChange={value => props.onChange(value as CopilotAgentMode)}
            />
        </div>
    )
}
