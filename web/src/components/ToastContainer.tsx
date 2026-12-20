import { useNavigate } from '@tanstack/react-router'
import { PRESERVE_SESSION_SIDEBAR_SCROLL } from '@/lib/sessionNavigation'
import { Toast } from '@/components/ui/Toast'
import { useToast } from '@/lib/toast-context'
import { QuestionToastLifetime } from './QuestionToastLifetime'

export function ToastContainer() {
    const navigate = useNavigate()
    const { toasts, removeToast } = useToast()

    if (toasts.length === 0) {
        return null
    }

    return (
        <div
            className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+1rem)] z-50 flex flex-col items-center gap-2 px-3"
            aria-live="polite"
        >
            {toasts.map(toast => toast.replaceGroup === 'windows-progress' && toast.url?.includes('pendingRequestId=')
                ? <QuestionToastLifetime key={'question-' + toast.id} toast={toast} remove={removeToast} />
                : null)}
            {toasts.map((toast) => (
                <Toast
                    key={toast.id}
                    title={toast.title}
                    body={toast.body}
                    action={toast.action ? {
                        label: toast.action.label,
                        onClick: () => {
                            removeToast(toast.id)
                            toast.action?.onClick()
                        }
                    } : undefined}
                    className="cursor-pointer"
                    onClick={() => {
                        removeToast(toast.id)
                        if (toast.sessionId) {
                            const query = new URLSearchParams(toast.url?.split('?')[1])
                            const pendingRequestId = query.get('pendingRequestId')
                            void navigate({
                                to: '/sessions/$sessionId',
                                params: { sessionId: toast.sessionId },
                                ...(pendingRequestId ? { search: { pendingRequestId } } : {}),
                                ...PRESERVE_SESSION_SIDEBAR_SCROLL,
                            })
                            return
                        }
                        if (toast.url) {
                            void navigate({ to: toast.url })
                        }
                    }}
                    onClose={() => removeToast(toast.id)}
                />
            ))}
        </div>
    )
}
