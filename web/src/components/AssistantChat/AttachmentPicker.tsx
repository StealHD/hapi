import { ChatGlassSurface } from '@/components/ui/ChatGlassSurface'
import './composer-picker.css'
import { ControlButton } from '@/components/ui/glass-controls'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useCallback, useRef, type ChangeEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useComposerPicker } from './ComposerPanels'
import { CloseIcon, PlusIcon } from '@/components/icons'
import { useTranslation } from '@/lib/use-translation'

type AttachmentSource = 'photos' | 'camera' | 'files'

export type AttachmentPickerProps = {
    disabled?: boolean
    onFilesSelected: (files: readonly File[]) => void | Promise<void>
}

function PhotoIcon() {
    return (
        <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <circle cx="8.5" cy="9.5" r="1.5" />
            <path d="m3 16 4.5-4.5a2 2 0 0 1 2.8 0l2.2 2.2 1.2-1.2a2 2 0 0 1 2.8 0L21 15.9" />
        </svg>
    )
}

function CameraIcon() {
    return (
        <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M4 8.5A2.5 2.5 0 0 1 6.5 6H8l1.2-2h5.6L16 6h1.5A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5Z" />
            <circle cx="12" cy="12.5" r="3.25" />
        </svg>
    )
}

function FileIcon() {
    return (
        <svg
            aria-hidden="true"
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <path d="M6 3h8l4 4v14H6z" />
            <path d="M14 3v5h5M9 13h6M9 17h6" />
        </svg>
    )
}

function PickerAction(props: {
    label: string
    icon: ReactNode
    onClick: () => void
    testId: string
}) {
    return (
        <ControlButton
            type="button"
            data-testid={props.testId}
            onClick={props.onClick}
            className="composer-source-action flex min-h-24 flex-col items-center justify-center gap-2 rounded-2xl border border-[var(--app-border)] bg-[var(--app-secondary-bg)] px-3 py-3 text-sm font-medium text-[var(--app-fg)] transition-colors hover:border-[var(--app-link)] hover:bg-[var(--app-subtle-bg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--app-link)] active:scale-[0.98]"
        >
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--app-subtle-bg)] text-[var(--app-fg)]/70">
                {props.icon}
            </span>
            <span>{props.label}</span>
        </ControlButton>
    )
}

export function AttachmentPicker(props: AttachmentPickerProps) {
    const { t } = useTranslation()
    const { tray, open, setOpen, visible, triggerProps, panelProps } = useComposerPicker('attachment', props.disabled)
    const photosInputRef = useRef<HTMLInputElement>(null)
    const cameraInputRef = useRef<HTMLInputElement>(null)
    const filesInputRef = useRef<HTMLInputElement>(null)

    const handleInputChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.currentTarget.files ?? [])
        // Reset the native input so choosing the same file again still emits a
        // change event after the attachment has been removed.
        event.currentTarget.value = ''
        if (files.length === 0) return
        props.onFilesSelected(files)
    }, [props.onFilesSelected])

    const openSource = useCallback((source: AttachmentSource) => {
        setOpen(false)
        if (source === 'photos') {
            photosInputRef.current?.click()
        } else if (source === 'camera') {
            cameraInputRef.current?.click()
        } else {
            filesInputRef.current?.click()
        }
    }, [setOpen])

    const trigger = (
        <ControlButton
            {...triggerProps}
            {...(tray && { onClick: () => setOpen(!open) })}
            type="button"
            data-testid="composer-attachment-picker-trigger"
            aria-label={t('composer.attach')}
            title={t('composer.attach')}
            disabled={props.disabled}
            data-glass-flat
            className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--app-fg)]/60 transition-colors hover:bg-[var(--app-bg)] hover:text-[var(--app-fg)] disabled:cursor-not-allowed disabled:opacity-50"
        >
            <PlusIcon className="size-[22px]" />
        </ControlButton>
    )
    const actions = (
        <div className="composer-source-grid grid grid-cols-3 gap-2 pt-3">
            <PickerAction
                testId="composer-attachment-picker-photos"
                label={t('composer.attachmentPicker.photos')}
                icon={<PhotoIcon />}
                onClick={() => openSource('photos')}
            />
            <PickerAction
                testId="composer-attachment-picker-camera"
                label={t('composer.attachmentPicker.camera')}
                icon={<CameraIcon />}
                onClick={() => openSource('camera')}
            />
            <PickerAction
                testId="composer-attachment-picker-files"
                label={t('composer.attachmentPicker.files')}
                icon={<FileIcon />}
                onClick={() => openSource('files')}
            />
        </div>
    )

    return (
        <>
            {tray ? (
                <>
                    {trigger}
                    {visible && createPortal(
                        <ChatGlassSurface
                            {...panelProps}
                            role="dialog"
                            aria-label={t('composer.attachmentPicker.title')}
                            data-testid="composer-attachment-picker"
                            className="composer-source-panel composer-tool-panel mx-auto w-full max-w-content"
                            scrollClassName="composer-tool-scroll p-3"
                        >
                            <h3 className="px-1 text-sm font-semibold">{t('composer.attachmentPicker.title')}</h3>
                            <p className="sr-only">{t('composer.attachmentPicker.description')}</p>
                            {actions}
                        </ChatGlassSurface>,
                        tray
                    )}
                </>
            ) : (
                <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
                    <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
                    <DialogPrimitive.Portal>
                        <DialogPrimitive.Overlay className="fixed inset-0 z-[70] bg-black/45" />
                        <DialogPrimitive.Content asChild>
                            <ChatGlassSurface
                                data-testid="composer-attachment-picker"
                                className="composer-source-panel glass-panel fixed inset-x-0 bottom-0 z-[71] mx-auto w-full max-w-lg rounded-t-[28px] border border-[var(--app-border)] bg-[var(--app-dialog-bg)] shadow-2xl animate-slide-up sm:bottom-4 sm:rounded-2xl"
                            >
                                <div className="composer-source-scroll overflow-y-auto overscroll-contain rounded-[inherit] p-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
                                    <div className="flex items-center justify-between gap-3 px-1">
                                        <DialogPrimitive.Title className="text-base font-semibold text-[var(--app-fg)]">
                                            {t('composer.attachmentPicker.title')}
                                        </DialogPrimitive.Title>
                                        <DialogPrimitive.Close asChild>
                                            <ControlButton
                                                type="button"
                                                aria-label={t('button.close')}
                                                title={t('button.close')}
                                                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--app-hint)] transition-colors hover:bg-[var(--app-subtle-bg)] hover:text-[var(--app-fg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--app-link)]"
                                            >
                                                <CloseIcon className="h-4 w-4" />
                                            </ControlButton>
                                        </DialogPrimitive.Close>
                                    </div>
                                    <DialogPrimitive.Description className="sr-only">
                                        {t('composer.attachmentPicker.description')}
                                    </DialogPrimitive.Description>

                                    {actions}
                                </div>
                            </ChatGlassSurface>
                        </DialogPrimitive.Content>
                    </DialogPrimitive.Portal>
                </DialogPrimitive.Root>
            )}

            <input
                ref={photosInputRef}
                type="file"
                accept="image/*"
                multiple
                tabIndex={-1}
                aria-hidden="true"
                className="hidden"
                data-testid="composer-attachment-input-photos"
                onChange={handleInputChange}
            />
            <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                tabIndex={-1}
                aria-hidden="true"
                className="hidden"
                data-testid="composer-attachment-input-camera"
                onChange={handleInputChange}
            />
            <input
                ref={filesInputRef}
                type="file"
                accept="*/*"
                multiple
                tabIndex={-1}
                aria-hidden="true"
                className="hidden"
                data-testid="composer-attachment-input-files"
                onChange={handleInputChange}
            />
        </>
    )
}
