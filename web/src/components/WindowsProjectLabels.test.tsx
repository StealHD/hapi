import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { I18nContext } from '@/lib/i18n-context'
import { zhCN } from '@/lib/locales'
import { useTranslation } from '@/lib/use-translation'
import { WindowsProjectLabels } from './WindowsProjectLabels'

function Info() {
    const { t } = useTranslation()
    return <div>{t('tool.permissionControl.locked')} / {t('sessions.desktop.queue')} / {t('composer.hostUnreported')} / {t('personal')}</div>
}

it('keeps Mac and Windows control notices separate without replacing arbitrary content', () => {
    const labels: Record<string, string> = { ...zhCN, personal: 'Mac 项目' }
    render(<I18nContext.Provider value={{ t: key => labels[key] ?? key, locale: 'zh-CN', setLocale: () => {} }}>
        <Info /><WindowsProjectLabels><Info /></WindowsProjectLabels>
    </I18nContext.Provider>)
    expect(screen.getByText(/由 Windows 控制.*Windows 持有控制权.*Windows 暂未上报.*Mac 项目/)).toBeTruthy()
    expect(screen.getByText(/由 Mac 控制.*Mac 持有控制权.*Mac 暂未上报.*Mac 项目/)).toBeTruthy()
})
