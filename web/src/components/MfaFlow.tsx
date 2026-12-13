import { useEffect, useState, type FormEvent } from 'react'
import QRCode from 'qrcode'
import type { MfaSession } from '@hapi/protocol/apiTypes'
import { ApiClient, ApiError } from '@/api/client'
import type { AuthenticatorSetup, MfaPrompt, RecoveryConfirmation } from '@/api/security'
import { Button } from '@/components/ui/button'
import { ControlInput } from '@/components/ui/glass-controls'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { defaultPasskeyName } from '@/lib/passkey'
import { safeCopyToClipboard } from '@/lib/clipboard'
import { prepareDevice, registerDevice } from '@/lib/trustedDevice'
import { useTranslation } from '@/lib/use-translation'

const inputStyle = 'mt-1 block min-h-11 w-full rounded-xl border border-[var(--app-border)] bg-[var(--app-bg)] px-3 text-base text-[var(--app-fg)]'
const hint = 'text-sm leading-relaxed text-[var(--app-hint)]'
const field = 'block text-sm font-medium'

function errorKey(error: unknown) {
    if (error instanceof ApiError) {
        switch (error.code) {
            case 'rate_limited': return 'mfa.error.limit'
            case 'invalid_activation': return 'mfa.error.activation'
            case 'invalid_member_key': return 'mfa.error.memberKey'
            case 'challenge_expired':
            case 'setup_expired':
            case 'confirmation_expired': return 'mfa.error.expired'
            case 'device_storage': return 'mfa.error.storage'
            case 'invalid_code':
            case 'mfa_step_up_required': return 'mfa.error.code'
            case 'passkey_popup_blocked': return 'login.passkey.popupBlocked'
        }
        if (error.status === 429) return 'mfa.error.limit'
        if (error.status === 401) return 'mfa.error.expired'
    }
    return 'mfa.error.failed'
}

function OtpField({ code, change }: { code: string; change: (code: string) => void }) {
    const { t } = useTranslation()
    return <label className={field}>
        {t('mfa.code')}
        <ControlInput type="text" required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}"
            placeholder="000000" className={inputStyle + ' text-center font-mono text-xl tracking-[0.35em]'}
            value={code} onChange={event => change(event.target.value.replace(/\D/g, '').slice(0, 6))} />
    </label>
}

export function StepUpDialog(props: {
    title: string
    description?: string
    verify: (code: string) => Promise<void>
    close: () => void
}) {
    const { t } = useTranslation()
    const [code, setCode] = useState('')
    const [pending, setPending] = useState(false)
    const [error, setError] = useState<string>()
    async function submit(event: FormEvent) {
        event.preventDefault()
        if (pending || code.length !== 6) return
        setPending(true)
        setError(undefined)
        try {
            await props.verify(code)
            props.close()
        } catch (e) {
            setError(errorKey(e))
            setCode('')
        } finally {
            setPending(false)
        }
    }
    return <Dialog open onOpenChange={open => { if (!open && !pending) props.close() }}>
        <DialogContent className="max-w-sm">
            <DialogHeader>
                <DialogTitle>{props.title}</DialogTitle>
                <DialogDescription>{props.description || t('mfa.stepUp')}</DialogDescription>
            </DialogHeader>
            <form className="mt-4 space-y-4" onSubmit={submit}>
                <OtpField code={code} change={setCode} />
                {error && <p className="text-sm text-red-500" role="alert">{t(error)}</p>}
                <Button size="lg" className="w-full" disabled={pending || code.length !== 6}>{t('button.confirm')}</Button>
            </form>
        </DialogContent>
    </Dialog>
}

export function RecoveryCodes({ codes, saved, onSaved }: { codes: string[]; saved: boolean; onSaved: (value: boolean) => void }) {
    const { t } = useTranslation()
    const [copyLabel, setCopyLabel] = useState('button.copy')
    return <div className="space-y-3">
        <p className={hint}>{t('mfa.recovery.hint')}</p>
        <pre className="max-h-56 select-all overflow-auto rounded-xl bg-[var(--app-subtle-bg)] px-1 py-2 text-center text-[min(3.6vw,14px)] leading-6">{codes.join('\n')}</pre>
        <Button type="button" variant="outline" className="w-full" onClick={async () => {
            try { await safeCopyToClipboard(codes.join('\n')); setCopyLabel('message.copied') }
            catch { setCopyLabel('mfa.manualCopy') }
        }}>{t(copyLabel)}</Button>
        <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" className="size-5 shrink-0 accent-[var(--app-link)]" checked={saved}
                onChange={e => onSaved(e.target.checked)} />
            {t('mfa.saved')}
        </label>
    </div>
}

function AuthenticatorQr({ setup }: { setup: AuthenticatorSetup }) {
    const { t } = useTranslation()
    const [qr, setQr] = useState('')
    useEffect(() => {
        let active = true
        void QRCode.toDataURL(setup.uri, { width: 336, margin: 4 }).then(src => {
            if (active) setQr(src)
        }).catch(() => {}) // The manual secret is always available.
        return () => { active = false }
    }, [setup])
    return <div className="space-y-2">
        <p className={hint}>{t('mfa.scan')}</p>
        {qr && <img width={192} height={192} className="mx-auto rounded-lg" alt={t('mfa.qr')} src={qr} />}
        <code className="block select-all break-all rounded-lg bg-[var(--app-subtle-bg)] p-2 text-center text-sm">{setup.secret}</code>
    </div>
}

type Prepared = Awaited<ReturnType<typeof prepareDevice>>
type Stage =
    | { phase: 'setup' }
    | { phase: 'confirm'; setup: AuthenticatorSetup; prepared: Prepared }
    | { phase: 'enable'; confirmation: RecoveryConfirmation; prepared: Prepared }
    | { phase: 'verify'; challengeId: string }

/** Setup and recovery use the same server-side transaction. No secret or
 * challenge goes into the router, query cache or persistent React state. */
export function MfaFlow(props: {
    baseUrl: string
    prompt?: MfaPrompt
    memberApi?: ApiClient
    initialKey?: string
    rebind?: boolean
    cancel: () => void
    finish: (session: MfaSession) => void
}) {
    const { t } = useTranslation()
    const [stage, setStage] = useState<Stage>(() => props.prompt?.error === 'mfa_required'
        ? { phase: 'verify', challengeId: props.prompt.challengeId } : { phase: 'setup' })
    const [rebind, setRebind] = useState(Boolean(props.rebind))
    const enrollmentId = props.prompt?.error === 'mfa_enrollment_required' ? props.prompt.enrollmentId : undefined
    const firstEnrollment = Boolean(enrollmentId || props.memberApi)
    const [token, setToken] = useState(enrollmentId ? '' : props.initialKey ?? '')
    const [activation, setActivation] = useState('')
    const [name, setName] = useState(defaultPasskeyName)
    const [code, setCode] = useState('')
    const [saved, setSaved] = useState(false)
    const [pending, setPending] = useState(false)
    const [error, setError] = useState<string>()
    const [title, submitLabel] = {
        setup: [rebind ? 'mfa.rebind' : 'mfa.setup', firstEnrollment ? 'mfa.showQr' : 'mfa.next'],
        confirm: ['mfa.confirm', 'mfa.check'],
        enable: ['mfa.recovery', 'mfa.enable'],
        verify: ['mfa.verify', 'mfa.trust']
    }[stage.phase]
    const valid = stage.phase === 'setup' ? Boolean(enrollmentId || (token.trim() && (props.memberApi || activation.trim())))
        : stage.phase === 'confirm' ? code.length === 6
            : Boolean(name.trim()) && (stage.phase === 'enable' ? saved : code.length === 6)

    async function submit(event: FormEvent) {
        event.preventDefault()
        if (pending || !valid) return
        setPending(true)
        setError(undefined)
        const api = new ApiClient('', { baseUrl: props.baseUrl })
        try {
            if (stage.phase === 'setup') {
                // Fail before spending a one-time ticket if this browser cannot store keys.
                const prepared = await prepareDevice(props.baseUrl)
                const setup = enrollmentId ? await api.beginEnrollment(enrollmentId)
                    : props.memberApi ? await props.memberApi.enrollMember(token.trim())
                    : await api.startMfa(token.trim(), activation.trim())
                setToken('')
                setActivation('')
                setStage({ phase: 'confirm', setup, prepared })
            } else if (stage.phase === 'confirm') {
                const confirmation = await api.confirmMfa(stage.setup.setupId, code)
                setStage({ phase: 'enable', confirmation, prepared: stage.prepared })
            } else {
                const session = await registerDevice(props.baseUrl, name.trim(), device => stage.phase === 'verify'
                    ? api.verifyMfa(stage.challengeId, code, device) : api.enableMfa(stage.confirmation.confirmationId, device),
                    stage.phase === 'enable' ? stage.prepared : undefined)
                props.finish(session)
            }
        } catch (e) {
            setError(errorKey(e))
        } finally {
            setCode('')
            setPending(false)
        }
    }

    return <form className="mx-auto max-w-sm space-y-4" onSubmit={submit}>
        <div className="space-y-1" aria-live="polite">
            {stage.phase !== 'verify' && <p className="text-xs font-medium text-[var(--app-link)]">
                {t('mfa.progress', { step: { setup: 1, confirm: 2, enable: 3 }[stage.phase] })}
            </p>}
            <h2 className="text-lg font-semibold">{t(title)}</h2>
            <p className="break-all text-xs text-[var(--app-hint)]" dir="ltr">{props.baseUrl}</p>
        </div>
        {stage.phase === 'setup' && <>
            <p className={hint}>{t(enrollmentId ? 'mfa.firstLogin' : props.memberApi ? 'mfa.optIn'
                : rebind ? 'mfa.rebind.hint' : 'mfa.setup.hint')}</p>
            {!enrollmentId && <label className={field}>
                {t('login.placeholder')}
                <ControlInput type="password" className={inputStyle} autoComplete="current-password" required
                    value={token} onChange={e => setToken(e.target.value)} />
            </label>}
            {!firstEnrollment && <label className={field}>
                {t(rebind ? 'mfa.rebind.code' : 'mfa.activation')}
                <ControlInput type="password" className={inputStyle} autoComplete="off" required
                    value={activation} onChange={e => setActivation(e.target.value)} />
            </label>}
            <p className={hint}>{t('mfa.migration')}</p>
        </>}
        {stage.phase === 'confirm' && <AuthenticatorQr setup={stage.setup} />}
        {stage.phase === 'enable' && <>
            <p role="status" className="text-sm font-medium">{t('mfa.pendingEnable')}</p>
            <RecoveryCodes codes={stage.confirmation.recoveryCodes} saved={saved} onSaved={setSaved} />
        </>}
        {(stage.phase === 'verify' || stage.phase === 'enable') && <>
            <label className={field}>
                {t('mfa.deviceName')}
                <ControlInput className={inputStyle} required maxLength={64} autoComplete="off"
                    value={name} onChange={e => setName(e.target.value)} />
            </label>
            <p className={hint}>{t('mfa.trust.hint')}</p>
        </>}
        {(stage.phase === 'verify' || stage.phase === 'confirm') && <OtpField code={code} change={setCode} />}
        {error && <p className="text-sm text-red-500" role="alert">{t(error)}</p>}
        {stage.phase === 'setup' && !valid && !error && <p className={hint}>
            {t(!token.trim() ? 'login.error.enterToken' : rebind ? 'mfa.rebind.code' : 'mfa.missingActivation')}
        </p>}
        <Button type="submit" size="lg" className="w-full" disabled={pending || !valid} aria-busy={pending}>{t(submitLabel)}</Button>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--app-link)]">
            <Button variant="secondary" type="button" disabled={pending} onClick={props.cancel}>{t('button.cancel')}</Button>
            {(stage.phase === 'verify' || stage.phase === 'setup' && !firstEnrollment && !rebind) &&
                <button type="button" disabled={pending} onClick={() => {
                    setStage({ phase: 'setup' })
                    setRebind(true)
                    setCode('')
                    setActivation('')
                    setError(undefined)
                }}>{t('mfa.recover')}</button>}
        </div>
    </form>
}
