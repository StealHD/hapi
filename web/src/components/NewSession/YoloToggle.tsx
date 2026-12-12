import { GlassToggle } from '@/components/settings/GlassToggle'
import { useTranslation } from '@/lib/use-translation'

export function YoloToggle(props: {
    yoloMode: boolean
    isDisabled: boolean
    onToggle: (value: boolean) => void
    /** Native permission mode this preference maps to for the current agent. */
    nativeHint?: string
}) {
    const { t } = useTranslation()

    return (
        <div className="flex flex-col gap-1.5 px-3 py-3">
            <label className="text-xs font-medium text-[var(--app-hint)]">
                {t('newSession.yolo')}
            </label>
            <div className="flex items-center justify-between gap-3">
                <div className="flex flex-col">
                    <span className="text-sm text-[var(--app-fg)]">
                        {t('newSession.yolo.title')}
                    </span>
                    <span className="text-xs text-[var(--app-hint)]">
                        {t('newSession.yolo.desc')}
                    </span>
                    {props.nativeHint ? (
                        <span className="text-xs text-[var(--app-hint)]">
                            {t('newSession.yolo.mapsTo', { mode: props.nativeHint })}
                        </span>
                    ) : null}
                </div>
                <GlassToggle
                    label={t('newSession.yolo.title')}
                    checked={props.yoloMode}
                    disabled={props.isDisabled}
                    onChange={props.onToggle}
                />
            </div>
        </div>
    )
}
