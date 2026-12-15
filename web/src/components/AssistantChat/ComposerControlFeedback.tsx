import { useEffect, useState } from 'react'
import { CloseIcon, InfoIcon } from '@/components/icons'
import { Spinner } from '@/components/Spinner'
import { ChatGlassSurface } from '@/components/ui/ChatGlassSurface'
import { ControlButton } from '@/components/ui/glass-controls'
import { useTranslation } from '@/lib/use-translation'

// Only delay the visual acknowledgement. The request and the controls'
// disabled state start immediately, and an error always takes precedence.
export function ComposerControlFeedback({ pending, error, onDismiss }: {
    pending: string
    error?: string | null
    onDismiss?: () => void
}) {
    const { t } = useTranslation()
    const [visible, setVisible] = useState(false)
    useEffect(() => {
        if (error) return
        const timer = window.setTimeout(() => setVisible(true), 180)
        return () => window.clearTimeout(timer)
    }, [error])
    if (!error && !visible) return null

    return (
        <div className="chat-control-feedback" data-glass-skip="">
            <ChatGlassSurface className="glass-panel glass-surface chat-control-notice"
                role={error ? 'alert' : 'status'} aria-atomic="true">
                {error ? <InfoIcon className="size-4 shrink-0 text-[var(--app-badge-warning-text)]" />
                    : <Spinner size="sm" label={null} className="shrink-0 text-[var(--app-accent)] motion-reduce:animate-none" />}
                <span className="chat-control-text">{error || pending}</span>
                {error && onDismiss && (
                    <ControlButton type="button" aria-label={t('button.close')} onClick={onDismiss}>
                        <CloseIcon className="size-4" />
                    </ControlButton>
                )}
            </ChatGlassSurface>
        </div>
    )
}
