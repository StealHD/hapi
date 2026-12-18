import { useMemo, type ReactNode } from 'react'
import { I18nContext, type I18nContextValue } from '@/lib/i18n-context'
import { useTranslation } from '@/lib/use-translation'

// Limit the platform-specific labels to the selected project. Never rewrite
// arbitrary translated text, user content, or a second chat in another pane.
const hostKeys = new Set([
    'sessions.control.actions.queue', 'sessions.desktop.desktop', 'sessions.desktop.background',
    'sessions.desktop.queue', 'sessions.desktop.connection.runnerUnavailable', 'tool.permissionControl.locked',
    'composer.modelLocked', 'composer.hostUnreported', 'composer.stopOnMac', 'composer.settingsOnMac',
    'composer.modeRetryMac', 'composer.modeBusy',
])

export function WindowsProjectLabels({ children }: { children: ReactNode }) {
    const translations = useTranslation()
    const value = useMemo<I18nContextValue>(() => ({
        ...translations,
        t: (key, params) => translations.t(hostKeys.has(key) ? 'windows.' + key : key, params),
    }), [translations])
    return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}
