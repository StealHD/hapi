import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { TrustedDevice } from '@hapi/protocol/apiTypes'
import { MfaFlow, RecoveryCodes, StepUpDialog } from '@/components/MfaFlow'
import { SettingsPageContent, SettingsRow, SettingsSection } from '@/components/settings/SettingsPrimitives'
import { Button } from '@/components/ui/button'
import { ControlButton } from '@/components/ui/glass-controls'
import { resetAccountDocument } from '@/lib/accountStorage'
import { forgetDevice } from '@/lib/trustedDevice'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

type Action = 'disable' | 'regenerate' | 'revokeOthers' | TrustedDevice
const actionStyle = 'settings-action min-h-12 w-full px-4 py-3 text-left text-sm text-[var(--app-link)]'
const eventLabels = new Set(['activation', 'setup', 'confirm', 'recovery', 'recovery_codes', 'enable', 'disable',
    'login', 'runner', 'revoke', 'step_up', 'member_activation', 'reset_key'])

export default function SettingsSecurityPage() {
    const { api, baseUrl } = useAppContext()
    const { t, locale } = useTranslation()
    const [action, setAction] = useState<Action>()
    const [setup, setSetup] = useState(false)
    const [codes, setCodes] = useState<string[]>()
    const [saved, setSaved] = useState(false)
    const { data, isError, refetch } = useQuery({
        queryKey: ['account-security', baseUrl],
        queryFn: () => api.getSecurity(),
        retry: false,
        refetchInterval: 30_000,
    })
    const time = (ms: number) => new Date(ms).toLocaleString(locale)
    function exit() {
        forgetDevice(baseUrl)
        resetAccountDocument()
    }
    async function verify(code: string) {
        if (!action) return
        if (action === 'disable') {
            await api.disableMfa(code)
            exit()
            return
        }
        if (action === 'regenerate') {
            const result = await api.generateRecoveryCodes(code)
            setSaved(false)
            setCodes(result.recoveryCodes)
        } else {
            await api.revokeDevice(action === 'revokeOthers' ? { others: true } : { id: action.id }, code)
            if (action !== 'revokeOthers' && action.current) {
                exit()
                return
            }
        }
        void refetch()
    }

    if (setup) return <SettingsPageContent>
        <SettingsSection><div className="px-4 py-5">
            <MfaFlow baseUrl={baseUrl} rebind={data?.enabled} cancel={() => setSetup(false)}
                memberApi={data?.canSelfEnroll ? api : undefined}
                finish={() => window.location.reload()} />
        </div></SettingsSection>
    </SettingsPageContent>

    if (codes) return <SettingsPageContent>
        <SettingsSection title={t('mfa.recovery')}>
            <div className="mx-auto max-w-sm space-y-3 p-4">
                <RecoveryCodes codes={codes} saved={saved} onSaved={setSaved} />
                <Button className="w-full" disabled={!saved} onClick={() => setCodes(undefined)}>{t('members.done')}</Button>
            </div>
        </SettingsSection>
    </SettingsPageContent>

    if (!data) return <SettingsPageContent>
        {isError ? <div role="alert" className="space-y-3">
            <p className="text-sm text-[var(--app-hint)]">{t('mfa.unavailable')}</p>
            <Button variant="outline" onClick={() => void refetch()}>{t('button.retry')}</Button>
        </div> : <p>{t('loading')}</p>}
    </SettingsPageContent>

    const operation = typeof action === 'string' ? action : 'revoke'
    return <SettingsPageContent>
        <SettingsSection title={t('mfa.verify')}>
            <SettingsRow label={t(data.enabled ? 'mfa.enabled' : 'mfa.disabled')}
                description={t(data.enabled ? 'mfa.trust.hint' : 'mfa.intro')} />
            <ControlButton className={actionStyle} onClick={() => setSetup(true)}>
                {t(data.enabled ? 'mfa.rebind' : 'mfa.setup')}
            </ControlButton>
            {data.enabled && <>
                <SettingsRow label={t('mfa.recovery')} description={t('mfa.remaining', { count: data.remainingCodes })}
                    trailing={<Button variant="outline" size="sm" onClick={() => setAction('regenerate')}>{t('mfa.regenerate')}</Button>} />
                <ControlButton className={actionStyle + ' text-red-500'} onClick={() => setAction('disable')}>{t('mfa.disable')}</ControlButton>
            </>}
        </SettingsSection>
        {data.enabled && <SettingsSection title={t('mfa.devices')} description={t('mfa.native')}>
            {data.devices.map(device => <div key={device.id} className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <strong className="break-all text-sm">{device.name}</strong>
                        {device.online !== undefined && <span className="inline-flex items-center gap-1 text-xs text-[var(--app-hint)]">
                            <span aria-hidden className={'size-1.5 rounded-full ' + (device.online ? 'bg-emerald-500' : 'bg-current')} />
                            {t(device.online ? 'misc.online' : 'misc.offline')}
                        </span>}
                        {device.current && <span className="rounded-full bg-[var(--app-subtle-bg)] px-2 py-1 text-xs text-[var(--app-link)]">{t('mfa.current')}</span>}
                    </div>
                    <p className="text-xs text-[var(--app-hint)]">{t('mfa.seen', { time: time(device.lastSeenAt) })}</p>
                    <p className="text-xs text-[var(--app-hint)]">{device.expiresAt == null
                        ? t('mfa.runner') : t('mfa.expires', { time: time(device.expiresAt) })}</p>
                </div>
                <Button className="shrink-0" variant="outline" size="sm" onClick={() => setAction(device)}>{t('mfa.revoke')}</Button>
            </div>)}
            {data.devices.some(device => !device.current) &&
                <ControlButton className={actionStyle} onClick={() => setAction('revokeOthers')}>{t('mfa.revokeOthers')}</ControlButton>}
        </SettingsSection>}
        {data.events.length > 0 && <SettingsSection title={t('mfa.events')}>
            {data.events.map((event, i) => <SettingsRow key={i}
                label={eventLabels.has(event.action) ? t('mfa.event.' + event.action) : event.action}
                description={`${time(event.at)} · ${event.ip}`}
                trailing={<span className={event.result === 'ok' ? 'text-xs text-[var(--app-hint)]' : 'text-xs text-red-500'}>
                    {t(event.result === 'ok' ? 'mfa.ok' : 'mfa.failed')}
                </span>} />)}
        </SettingsSection>}
        {action && <StepUpDialog title={t('mfa.' + operation)}
            description={t('mfa.' + operation + '.hint', { device: typeof action === 'object' ? action.name : '' })}
            verify={verify} close={() => setAction(undefined)} />}
    </SettingsPageContent>
}
