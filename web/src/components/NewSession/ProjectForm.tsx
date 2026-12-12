import { useContext, useEffect, useRef, type ReactNode } from 'react'
import { getPermissionModeLabel, getPermissionModeTone, usesNativePermissionSelect, type PermissionMode } from '@hapi/protocol'
import { useTranslation } from '@/lib/use-translation'
import type { AgentType } from './types'
import { ProjectFormContext } from './SessionPicker'
import './project-form.css'

export function ProjectForm(props: { workspace?: boolean; children: ReactNode; actions: ReactNode }) {
    const formRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
        const form = formRef.current
        if (!props.workspace || !form || typeof ResizeObserver === 'undefined') return

        // On mobile the keyboard reduces the scrollport after the field has
        // received focus. Reapply its scroll padding once the new size is known.
        const observer = new ResizeObserver(() => {
            const field = document.activeElement
            if (field instanceof HTMLInputElement && field.type === 'text' && form.contains(field)) {
                field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }
        })
        observer.observe(form)
        return () => observer.disconnect()
    }, [props.workspace])

    return (
        <ProjectFormContext.Provider value={Boolean(props.workspace)}>
            <div ref={formRef} className={props.workspace ? 'project-form project-scroll' : 'settings-group mx-4 my-4 flex max-w-[44rem] flex-col md:mx-auto [&>div]:px-4'}>
                {props.children}
                {props.actions}
            </div>
        </ProjectFormContext.Provider>
    )
}

export function ProjectBasics({ children }: { children: ReactNode }) {
    const workspace = useContext(ProjectFormContext)
    if (!workspace) return <>{children}</>
    return <div className="project-basics settings-group">{children}</div>
}

export function ProjectOptions(props: {
    agent: AgentType
    model: string | null | undefined
    permission: PermissionMode
    extras: (string | false | undefined)[]
    warning: boolean
    children: ReactNode
}) {
    const { t } = useTranslation()
    const workspace = useContext(ProjectFormContext)
    if (!workspace) return <>{props.children}</>

    const native = usesNativePermissionSelect(props.agent)
    const permission = native
        ? props.permission === 'default' ? t('newSession.model.default') : getPermissionModeLabel(props.permission)
        : t('newSession.permission.managedTitle')
    const model = !props.model || props.model === 'Default' ? t('newSession.model.default') : props.model
    const extras = props.extras.filter(Boolean).join(' · ')
    return (
        <details className="project-options settings-group">
            <summary>
                <span className="flex items-center gap-2 text-sm font-semibold">
                    <span className="flex-1">{t('newSession.advanced')}</span>
                    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
                        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                </span>
                <span className="project-options-summary">
                    <span className="min-w-0 truncate" title={model}>{t('newSession.model')} · {model}</span>
                    <span data-tone={native ? getPermissionModeTone(props.permission) : undefined}>
                        {t('newSession.permission.label')} · {permission}
                    </span>
                    {extras && <span>{extras}</span>}
                    {props.warning && <span data-tone="warning">{t('newSession.optionsUnavailable')}</span>}
                </span>
            </summary>
            <div className="project-options-fields">{props.children}</div>
        </details>
    )
}
