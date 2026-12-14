import { GlassButton } from '@/components/liquid-glass/glass-button'
import { headerLensOptics, pwaHeaderLensOptics } from '@/components/ui/glass-optics'
import { useContext } from 'react'
import { WorkspaceBackContext } from '@/components/WorkspaceDock'
import { Outlet, useLocation, useNavigate } from '@tanstack/react-router'
import { useTranslation } from '@/lib/use-translation'
import { useAppGoBack } from '@/hooks/useAppGoBack'
import { SettingsNav } from '@/components/settings/SettingsNav'
import { getSettingsCategory } from './categories'

function BackIcon() {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5" aria-hidden="true">
            <path d="m15 18-6-6 6-6" />
        </svg>
    )
}

export default function SettingsLayout() {
    const { t } = useTranslation()
    const goBack = useAppGoBack()
    const workspaceBack = useContext(WorkspaceBackContext)
    const navigate = useNavigate()
    const pathname = useLocation({ select: (location) => location.pathname })
    const category = getSettingsCategory(pathname)
    const mobileTitleKey = pathname === '/settings/voice/voices'
        ? 'settings.voice.voice'
        : pathname === '/settings/voice/advanced'
            ? 'settings.voice.advanced.title'
            : category?.titleKey ?? 'settings.title'
    const mobileTitle = t(mobileTitleKey)

    return (
        <div className="flex h-full min-h-0 flex-col bg-[var(--app-bg)]">
            <header data-glass-skip className="settings-page-header shrink-0 border-b border-[var(--app-border)] bg-[var(--app-bg)]">
                <div className="workspace-page-bar mx-auto flex w-full max-w-content items-center gap-2 p-3 pt-[calc(0.75rem+var(--route-safe-area-top,env(safe-area-inset-top)))]">
                    <GlassButton type="button" optics={workspaceBack ? pwaHeaderLensOptics : headerLensOptics} onClick={() => {
                        if (workspaceBack || !window.matchMedia('(min-width: 64rem)').matches) goBack()
                        else void navigate({ to: '/sessions' })
                    }} aria-label={t('common.back')} className="workspace-clear-button">
                        <BackIcon />
                    </GlassButton>
                    <div className="min-w-0 flex-1 font-semibold">
                        <h1 className="workspace-page-title truncate text-lg lg:hidden">{mobileTitle}</h1>
                        <h1 className="workspace-page-title hidden truncate text-lg lg:block">{t('settings.title')}</h1>
                    </div>
                </div>
            </header>

            <div className="workspace-page-content min-h-0 flex-1">
                <div className="mx-auto flex h-full w-full max-w-content min-h-0">
                    <aside className="hidden w-56 shrink-0 border-r border-[var(--app-border)] lg:block">
                        <SettingsNav activeId={category?.id ?? 'display'} />
                    </aside>
                    <main className="app-scroll-y min-w-0 flex-1 lg:[scrollbar-gutter:stable_both-edges]">
                        <Outlet />
                    </main>
                </div>
            </div>
        </div>
    )
}
