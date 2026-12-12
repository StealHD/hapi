import { useTranslation } from '@/lib/use-translation'
import type { NewSessionServiceTier } from './types'
import { SessionPicker } from './SessionPicker'

export type { NewSessionServiceTier }

export function FastModeSelector(props: {
    visible: boolean
    value: NewSessionServiceTier
    isDisabled: boolean
    onChange: (value: NewSessionServiceTier) => void
}) {
    const { t } = useTranslation()

    if (!props.visible) {
        return null
    }

    return (
        <div className="flex flex-col gap-1.5 px-3 py-3">
            <label className="text-xs font-medium text-[var(--app-hint)]">
                {t('newSession.fastMode')}{' '}
                <span className="font-normal">({t('newSession.model.optional')})</span>
            </label>
            <SessionPicker
                label={t('newSession.fastMode')}
                value={props.value}
                options={[
                    { value: 'standard', label: t('misc.fastModeStandard') },
                    { value: 'fast', label: t('misc.fastModeFast') }
                ]}
                disabled={props.isDisabled}
                onChange={value => props.onChange(value as NewSessionServiceTier)}
            />
        </div>
    )
}
