import { useContext } from 'react'
import { GlassLayer, type GlassOptics } from '@/components/liquid-glass/glass-layer'
import { Button, type ButtonProps } from '@/components/ui/button'
import { Spinner } from '@/components/Spinner'
import { useTranslation } from '@/lib/use-translation'
import { ProjectFormContext } from './SessionPicker'

const actionOptics: GlassOptics = {
    frostEdge: 0.2,
    borderColor: '#fff',
    borderAlpha: 0.16,
    borderWidth: 0.75,
    dispersion: 0.04,
    shadow: 0.8,
}

function ProjectAction({ variant, children, ...props }: ButtonProps) {
    const workspace = useContext(ProjectFormContext)
    if (!workspace) return <Button variant={variant} {...props}>{children}</Button>
    const primary = variant !== 'secondary' && !props.disabled
    return (
        <Button variant="secondary" data-glass-host="" {...props}>
            <GlassLayer material="clear" backdrop=".project-scroll" blur={12} tint={primary ? 0.84 : 0.7}
                optics={actionOptics} swell={false} pull={false} />
            {children}
        </Button>
    )
}

export function ActionButtons(props: {
    isPending: boolean
    canCreate: boolean
    isDisabled: boolean
    createLabel?: string
    onCancel: () => void
    onCreate: () => void
}) {
    const { t } = useTranslation()

    return (
        <div data-glass-skip className="project-actions flex w-full justify-end gap-2 px-3 pt-3 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
            <ProjectAction
                variant="secondary"
                onClick={props.onCancel}
                disabled={props.isDisabled}
            >
                {t('button.cancel')}
            </ProjectAction>
            <ProjectAction
                onClick={props.onCreate}
                disabled={!props.canCreate}
                aria-busy={props.isPending}
                className="gap-2"
            >
                {props.isPending ? (
                    <>
                        <Spinner size="sm" label={null} className="text-current" />
                        {t('newSession.creating')}
                    </>
                ) : (
                    (props.createLabel ?? t('newSession.create'))
                )}
            </ProjectAction>
        </div>
    )
}
