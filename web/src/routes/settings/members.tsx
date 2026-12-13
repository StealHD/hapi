import { StepUpDialog } from '@/components/MfaFlow'
import { ControlButton, ControlInput } from '@/components/ui/glass-controls'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { HubMember, MemberAction } from '@hapi/protocol/apiTypes'
import { ApiError } from '@/api/client'
import { getNamespaceFromToken } from '@/lib/accountStorage'
import { SettingsPageContent, SettingsSection } from '@/components/settings/SettingsPrimitives'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { useAppContext } from '@/lib/app-context'
import { useTranslation } from '@/lib/use-translation'

const button = 'min-h-10 rounded-lg border border-[var(--app-border)] px-3 text-sm font-medium text-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] disabled:opacity-50'

export default function SettingsMembersPage() {
    const { api, token, trustedDevice } = useAppContext()
    const [step, setStep] = useState<{ member: HubMember; action: 'activation' | 'reset-key' }>()
    const { t, locale } = useTranslation()
    const owner = getNamespaceFromToken(token) === 'default'
    const [name, setName] = useState('')
    const [pending, setPending] = useState(false)
    const [error, setError] = useState('')
    // Do not store issued keys in the query/mutation cache or browser storage.
    const [issued, setIssued] = useState<{ username: string; key: string; expiresAt?: number } | null>(null)
    const [copied, setCopied] = useState(false)
    const keyPanel = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (issued) keyPanel.current?.scrollIntoView?.({ block: 'nearest' })
    }, [issued])
    const query = useQuery({
        queryKey: ['admin-members'],
        queryFn: () => api.getMembers(),
        enabled: owner,
        retry: false,
        refetchInterval: 30_000
    })
    if (!owner) return <SettingsPageContent description={t('members.forbidden')}>{null}</SettingsPageContent>

    async function run(username: string, update?: { member: HubMember; action: MemberAction }) {
        if (pending || issued) return
        if (update && update.action !== 'enable' && !window.confirm(t('members.confirm.' + update.action, { username }))) return
        if (trustedDevice && update?.action === 'reset-key') {
            setStep({ member: update.member, action: 'reset-key' })
            return
        }
        setPending(true)
        setError('')
        try {
            const result = update
                ? await api.updateMember(update.member.id, update.action)
                : await api.createMember(username)
            if (result.key) {
                setCopied(false)
                setIssued({ username, key: result.key })
            }
            if (!update) setName('')
            void query.refetch()
        } catch (e) {
            setError(t(e instanceof ApiError && e.status === 409 ? 'members.duplicate'
                : e instanceof ApiError && e.status === 400 ? 'members.invalid' : 'members.failed'))
        } finally {
            setPending(false)
        }
    }

    async function verify(code: string) {
        if (!step) return
        const { id, username } = step.member
        setCopied(false)
        setError('')
        if (step.action === 'activation') {
            const result = await api.issueActivation(id, code)
            setIssued({ username, key: result.activationCode, expiresAt: result.expiresAt })
        } else {
            const result = await api.updateMember(id, 'reset-key', code)
            if (result.key) setIssued({ username, key: result.key })
        }
        void query.refetch()
    }
    const busy = pending || !!issued || !!step
    return (
        <SettingsPageContent description={t(trustedDevice ? 'mfa.members' : 'members.description')}>
            {step && <StepUpDialog title={t(step.action === 'activation' ? 'mfa.issue' : 'members.reset-key')}
                description={t('mfa.issue.hint', { username: step.member.username })}
                verify={verify} close={() => setStep(undefined)} />}
            <SettingsSection title={t('members.add')}>
                <form className="flex gap-2 p-3" onSubmit={e => { e.preventDefault(); void run(name.trim()) }}>
                    <ControlInput className="min-w-0 flex-1 rounded-lg border border-[var(--app-border)] bg-[var(--app-bg)] px-3"
                        aria-label={t('members.name')} placeholder={t('members.name')} value={name}
                        maxLength={64} required autoComplete="off" disabled={busy} onChange={e => setName(e.target.value)} />
                    <ControlButton type="submit" className={button} disabled={busy || !name.trim()}>{t('members.add')}</ControlButton>
                </form>
                {error && <p role="alert" className="px-3 pb-3 text-sm text-red-500">{error}</p>}
                {issued && (
                    <div ref={keyPanel} className="space-y-3 p-3" role="status">
                        <p className="break-words text-sm">{issued.expiresAt
                            ? t('mfa.issued', { username: issued.username, time: new Date(issued.expiresAt).toLocaleString(locale) })
                            : t('members.once', { username: issued.username })}</p>
                        <code className="block select-all break-all rounded-lg bg-[var(--app-subtle-bg)] p-3">{issued.key}</code>
                        <div className="flex gap-2">
                            <ControlButton className={button} onClick={async () => {
                                try {
                                    await safeCopyToClipboard(issued.key)
                                    setCopied(true)
                                } catch { setError(t('members.copyFailed')) }
                            }}>{t(copied ? 'members.copied' : 'members.copy')}</ControlButton>
                            <ControlButton className={button} onClick={() => { setIssued(null); setError('') }}>{t('members.done')}</ControlButton>
                        </div>
                    </div>
                )}
            </SettingsSection>
            <SettingsSection title={t('members.list')}>
                {query.isLoading && <p className="p-3">{t('loading')}</p>}
                {query.isError && <p role="alert" className="p-3">{t('members.failed')}</p>}
                {query.data?.users.length === 0 && <p className="p-3 text-sm text-[var(--app-hint)]">{t('members.empty')}</p>}
                {query.data?.users.map(member => {
                    const active = member.status === 'active'
                    const actions: MemberAction[] = [active ? 'disable' : 'enable', 'reset-key']
                    return (
                        <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <strong className="break-all">{member.username}</strong>
                                    <span className="shrink-0 rounded-full bg-[var(--app-subtle-bg)] px-2 py-1 text-xs">
                                        {t('members.' + member.status)}
                                    </span>
                                </div>
                                <p className="mt-1 text-xs text-[var(--app-hint)]">{t('members.activity', {
                                    count: member.onlineDevices,
                                    time: member.lastActiveAt ? new Date(member.lastActiveAt).toLocaleString(locale) : t('members.never')
                                })}</p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {trustedDevice && active && !member.canSelfEnroll && <ControlButton className={button} disabled={busy}
                                    onClick={() => setStep({ member, action: 'activation' })}>{t('mfa.issue')}</ControlButton>}
                                {actions.map(action => <ControlButton key={action} disabled={busy} className={button}
                                    onClick={() => void run(member.username, { member, action })}>{t('members.' + action)}</ControlButton>)}
                            </div>
                        </div>
                    )
                })}
            </SettingsSection>
        </SettingsPageContent>
    )
}
