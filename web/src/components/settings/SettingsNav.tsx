import { ControlButton } from '@/components/ui/glass-controls'
import { getNamespaceFromToken } from '@/lib/accountStorage'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from '@/lib/use-translation'
import { useAppearance } from '@/hooks/useTheme'
import { useFontScale } from '@/hooks/useFontScale'
import { useComposerEnterBehavior } from '@/hooks/useComposerEnterBehavior'
import { useAppContext } from '@/lib/app-context'
import { settingsCategories, type SettingsCategory } from '@/routes/settings/categories'
import { ChevronRightIcon } from './SettingsPrimitives'

const MOBILE_GROUPS: ReadonlyArray<ReadonlyArray<SettingsCategory['id']>> = [
    ['general', 'security', 'display', 'chat', 'shortcuts', 'voice'],
    ['machines', 'members', 'storage', 'usage'],
    ['about']
]

const OWNER_ONLY_CATEGORIES = new Set(['storage', 'usage', 'members', 'voice'])

const CATEGORY_PATHS = {
    general: 'M3 6h4m4 0h10M3 12h10m4 0h4M3 18h4m4 0h10M7 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0m-6 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    security: 'M12 2 4 5v6c0 5 3 8.5 8 11 5-2.5 8-6 8-11V5L12 2ZM8.5 11.5 11 14l5-5',
    display: 'M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
    chat: 'M21 11a9 8 0 0 1-12 7.55L4 21l1.25-4.7A9 8 0 1 1 21 11ZM8 10h8m-8 4h5',
    shortcuts: 'M8 8H5.5A2.5 2.5 0 1 1 8 5.5v13A2.5 2.5 0 1 1 5.5 16h13a2.5 2.5 0 1 1-2.5 2.5v-13A2.5 2.5 0 1 1 18.5 8H8Z',
    voice: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v3',
    machines: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 17v3m-4 0h8',
    members: 'M5 8a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M2 19a6.5 5 0 0 1 13 0M16 5a3 3 0 0 1 0 6m1 3q5 .5 5 5',
    storage: 'M4 6.5a8 3 0 1 0 16 0 8 3 0 1 0-16 0V17a8 3 0 0 0 16 0V6.5M4 12a8 3 0 0 0 16 0',
    usage: 'M4 19V9m5 10V4m6 15v-6m5 6V7',
    about: 'M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 7.5v.2M11 11h1v5m-1.5 0h3',
} satisfies Record<SettingsCategory['id'], string>

export function SettingsNav(props: { activeId?: string; mobile?: boolean }) {
    const navigate = useNavigate()
    const { token } = useAppContext()
    const { t, locale } = useTranslation()
    const { appearance } = useAppearance()
    const { fontScale } = useFontScale()
    const { composerEnterBehavior } = useComposerEnterBehavior()

    const summaries: Record<string, string> = {
        general: locale === 'zh-CN' ? '简体中文' : locale === 'ru' ? 'Русский' : locale === 'ja' ? '日本語' : 'English',
        display: `${t(`settings.display.appearance.${appearance}`)} · ${Math.round(fontScale * 100)}%`,
        chat: t(`settings.chat.enterBehavior.${composerEnterBehavior}`),
        voice: t('settings.hub.voice.summary'),
        machines: t('settings.hub.machines.summary'),
        storage: t('settings.storage.summary'),
        usage: t('settings.usage.summary'),
        about: `v${__APP_VERSION__}`,
    }
    const visibleCategories = settingsCategories.filter((category) => !OWNER_ONLY_CATEGORIES.has(category.id) || getNamespaceFromToken(token) === 'default')

    const renderCategory = (category: SettingsCategory) => (
        <ControlButton
            key={category.id}
            type="button"
            data-glass-flat=""
            onClick={() => navigate({ to: category.path })}
            aria-current={props.activeId === category.id ? 'page' : undefined}
            className={props.mobile
                ? 'settings-action flex min-h-14 w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left'
                : 'settings-action flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm'}
        >
            <svg
                aria-hidden="true"
                className={props.mobile ? 'settings-nav-icon size-8 p-1.5' : 'settings-nav-icon size-6 p-1'}
                viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"
            >
                <path d={CATEGORY_PATHS[category.id]} />
            </svg>
            <span className="min-w-0 flex-1">
                <span className="block font-medium">{t(category.titleKey)}</span>
                {props.mobile && summaries[category.id] ? <span className="mt-0.5 block truncate text-sm text-[var(--app-hint)]">{summaries[category.id]}</span> : null}
            </span>
            {props.mobile ? <ChevronRightIcon className="h-4 w-4 shrink-0 text-[var(--app-hint)]" /> : null}
        </ControlButton>
    )

    return (
        <nav aria-label={t('settings.title')} className={props.mobile ? 'mx-4 mt-2 space-y-4 pb-5' : 'space-y-0.5 p-3'}>
            {props.mobile
                ? MOBILE_GROUPS.map((ids) => {
                    const categories = visibleCategories.filter((category) => ids.includes(category.id))
                    return categories.length > 0 ? <div className="settings-group" key={ids[0]}>{categories.map(renderCategory)}</div> : null
                })
                : visibleCategories.map(renderCategory)}
        </nav>
    )
}
