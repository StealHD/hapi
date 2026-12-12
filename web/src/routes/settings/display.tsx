import { ControlButton, ControlInput } from '@/components/ui/glass-controls'
import { SettingsSegmentedControl } from '@/components/settings/SettingsSegmentedControl'
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from '@/lib/use-translation'
import { getAppearanceOptions, useAppearance, useTheme } from '@/hooks/useTheme'
import { getColorThemeOptions, useColorTheme, type ColorThemePreset } from '@/hooks/useColorTheme'
import { getFontScaleOptions, useFontScale } from '@/hooks/useFontScale'
import { getTerminalFontSizeOptions, useTerminalFontSize } from '@/hooks/useTerminalFontSize'
import { getSessionListStatusModeOptions, useSessionListStatusMode } from '@/hooks/useSessionListStatusMode'
import { isIndicatorSmoothingEnabled, setIndicatorSmoothing } from '@/hooks/useLowRateAnimation'
import { useKeepUnreadSessionsVisible } from '@/hooks/useKeepUnreadSessionsVisible'
import { usePinInProgressSessions } from '@/hooks/usePinInProgressSessions'
import { MAX_SESSION_PREVIEW_LIMIT, MIN_SESSION_PREVIEW_LIMIT, normalizeSessionPreviewLimit, useSessionPreviewLimit } from '@/hooks/useSessionPreviewLimit'
import { useThemeColors, type ThemeColorKeyId } from '@/hooks/useThemeColors'
import { useSessionHeaderMetadata, type SessionHeaderMetadataKey } from '@/hooks/useSessionHeaderMetadata'
import { useAppBadgePreference } from '@/hooks/useAppBadgePreference'
import { useOpenExternalLinksInNewTab } from '@/hooks/useOpenExternalLinksInNewTab'
import { CheckIcon, SettingsChoiceGroup, SettingsFieldLabel, SettingsPageContent, SettingsRow, SettingsSection, SettingsSwitch } from '@/components/settings/SettingsPrimitives'

function MinusIcon() {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" aria-hidden="true"><path d="M5 12h14" /></svg>
}

function PlusIcon() {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-4 w-4" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
}

type ThemeColors = ReturnType<typeof useThemeColors>

function ColorThemePicker(props: { value: ColorThemePreset; onChange: (theme: ColorThemePreset) => void; getColor: ThemeColors['getPickerValue'] }) {
    const { t } = useTranslation()

    return (
        <div className="px-4 py-3">
            <SettingsFieldLabel>{t('settings.display.colorTheme')}</SettingsFieldLabel>
            <div role="radiogroup" aria-label={t('settings.display.colorTheme')} className="settings-theme-grid">
                {getColorThemeOptions().map((option) => (
                    <ColorThemeOption
                        key={option.value}
                        theme={option.value}
                        getColor={props.getColor}
                        label={t(option.labelKey)}
                        selected={props.value === option.value}
                        onSelect={props.onChange}
                    />
                ))}
            </div>
        </div>
    )
}

function ColorThemeOption(props: {
    theme: ColorThemePreset
    getColor: ThemeColors['getPickerValue']
    label: string
    selected: boolean
    onSelect: (theme: ColorThemePreset) => void
}) {
    const color = (id: ThemeColorKeyId) => props.getColor(id, props.theme)
    const bg = color('background')
    const text = color('text')
    const accent = color('accent')
    return (
        <label className="settings-theme-option" data-selected={props.selected || undefined}>
            <ControlInput type="radio" name="color-theme" value={props.theme} checked={props.selected} onChange={() => props.onSelect(props.theme)} className="sr-only" />
            <svg aria-hidden="true" className="settings-theme-preview" viewBox="0 0 132 78" fill="none" strokeLinecap="round" style={{ backgroundColor: bg }}>
                <rect width="132" height="16" fill={color('surface')} />
                <path d="M10 5 7 8l3 3" stroke={accent} strokeWidth="1.6" />
                <rect x="16" y="4" width="8" height="8" rx="3" fill={accent} />
                <path d="M29 8h29" stroke={text} strokeWidth="3" />
                <rect x="67" y="21" width="57" height="14" rx="7" fill={color('userBubble')} />
                <path d="M75 28h39" stroke={text} strokeOpacity=".7" strokeWidth="2.6" />
                <circle cx="12" cy="44" r="4" fill={accent} />
                <path d="M21 43h67m-67 6h45" stroke={text} strokeOpacity=".72" strokeWidth="2.6" />
                <rect x="7" y="58" width="118" height="15" rx="7.5" fill={color('surface')} stroke={color('border')} />
                <path d="M13 65.5h5m-2.5-2.5v5m9-2.5h20" stroke={color('hint')} strokeWidth="1.6" />
                <circle cx="117" cy="65.5" r="5.3" fill={accent} />
                <path d="M117 68v-5m-2 2 2-2 2 2" stroke={bg} strokeWidth="1.2" />
            </svg>
            <span className="font-medium">{props.label}</span>
            {props.selected ? <span className="settings-theme-check"><CheckIcon className="size-[14px]" /></span> : null}
        </label>
    )
}

function FontSizePicker<T extends number>(props: {
    label: string
    name: string
    options: ReadonlyArray<{ value: T; label: string }>
    value: T
    onChange: (value: T) => void
    children: ReactNode
}) {
    return (
        <div className="px-4 py-3">
            <SettingsFieldLabel>{props.label}</SettingsFieldLabel>
            <div className="settings-size-options" role="radiogroup" aria-label={props.label}>
                {props.options.map((option) => (
                    <label key={option.value} className="settings-choice">
                        <ControlInput type="radio" name={props.name} value={option.value} checked={option.value === props.value} onChange={() => props.onChange(option.value)} className="sr-only" />
                        {option.label}
                    </label>
                ))}
            </div>
            <div className="settings-size-preview" aria-hidden="true">{props.children}</div>
        </div>
    )
}

function SessionPreviewLimitControl() {
    const { t } = useTranslation()
    const { sessionPreviewLimit, setSessionPreviewLimit } = useSessionPreviewLimit()
    const [draft, setDraft] = useState(String(sessionPreviewLimit))

    useEffect(() => setDraft(String(sessionPreviewLimit)), [sessionPreviewLimit])

    const commit = () => {
        const parsed = draft.trim() === '' ? sessionPreviewLimit : Number(draft)
        const next = normalizeSessionPreviewLimit(parsed)
        setSessionPreviewLimit(next)
        setDraft(String(next))
    }
    const step = (delta: number) => setSessionPreviewLimit(normalizeSessionPreviewLimit(sessionPreviewLimit + delta))

    return (
        <SettingsRow label={t('settings.display.sessionPreviewLimit')} trailing={
            <div className="settings-stepper flex h-10 items-center">
                <ControlButton type="button" onClick={() => step(-1)} disabled={sessionPreviewLimit <= MIN_SESSION_PREVIEW_LIMIT} aria-label={t('settings.display.sessionPreviewLimit.decrease')} data-glass-flat="" className="flex h-10 w-10 items-center justify-center disabled:opacity-40"><MinusIcon /></ControlButton>
                <ControlInput
                    aria-label={t('settings.display.sessionPreviewLimit')}
                    type="number"
                    inputMode="numeric"
                    min={MIN_SESSION_PREVIEW_LIMIT}
                    max={MAX_SESSION_PREVIEW_LIMIT}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onBlur={commit}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter') { commit(); event.currentTarget.blur() }
                        if (event.key === 'Escape') { setDraft(String(sessionPreviewLimit)); event.currentTarget.blur() }
                    }}
                    data-glass-flat="" className="h-9 w-12 bg-transparent text-center text-sm tabular-nums text-[var(--app-fg)] outline-none"
                />
                <ControlButton type="button" onClick={() => step(1)} disabled={sessionPreviewLimit >= MAX_SESSION_PREVIEW_LIMIT} aria-label={t('settings.display.sessionPreviewLimit.increase')} data-glass-flat="" className="flex h-10 w-10 items-center justify-center disabled:opacity-40"><PlusIcon /></ControlButton>
            </div>
        } />
    )
}

function ThemeColorControls(props: { colors: ThemeColors }) {
    const { t } = useTranslation()
    const { keys, getPickerValue, isCustomized, hasAnyCustom, setColor, resetColor, resetAll } = props.colors
    return (
        <details open={hasAnyCustom} className="group">
            <summary className="settings-action flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-[var(--app-fg)]">
                <span className="min-w-0">
                    <span className="block text-sm font-medium">{t('settings.display.themeColors.title')}</span>
                    <span className="mt-0.5 block text-xs text-[var(--app-hint)]">{t('settings.display.themeColors.description')}</span>
                </span>
                <span className="shrink-0 whitespace-nowrap text-sm text-[var(--app-hint)]">{hasAnyCustom ? t('settings.voice.advanced.customizedBadge') : t('settings.display.themeColors.expand')}</span>
            </summary>
            <div className="px-4 pb-4">
                {hasAnyCustom ? <div className="mb-3 text-right"><ControlButton type="button" onClick={resetAll} className="text-sm text-[var(--app-link)] hover:underline">{t('settings.display.themeColors.resetAll')}</ControlButton></div> : null}
                <div className="grid gap-3 sm:grid-cols-2">
                    {keys.map((key) => (
                        <div key={key.id} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--app-subtle-bg)] px-2.5 py-2">
                            <span className="min-w-0 truncate text-sm text-[var(--app-fg)]">{t(key.labelKey)}</span>
                            <span className="flex shrink-0 items-center gap-2">
                                {isCustomized(key.id) ? <ControlButton type="button" onClick={(event) => { event.preventDefault(); resetColor(key.id as ThemeColorKeyId) }} className="text-xs text-[var(--app-hint)] hover:text-[var(--app-link)]">{t('settings.display.themeColors.reset')}</ControlButton> : null}
                                <ControlInput type="color" aria-label={t(key.labelKey)} value={getPickerValue(key.id)} onChange={(event) => setColor(key.id as ThemeColorKeyId, event.target.value)} className="h-8 w-10 cursor-pointer border-0 bg-transparent p-0" />
                            </span>
                        </div>
                    ))}
                </div>
            </div>
        </details>
    )
}

export default function SettingsDisplayPage() {
    const { t } = useTranslation()
    const { appearance, setAppearance } = useAppearance()
    const { colorScheme } = useTheme()
    const { colorTheme, setColorTheme } = useColorTheme()
    const colors = useThemeColors()
    const { fontScale, setFontScale } = useFontScale()
    const { terminalFontSize, setTerminalFontSize } = useTerminalFontSize()
    const { sessionListStatusMode, setSessionListStatusMode } = useSessionListStatusMode()
    const { pinInProgressMode, setPinInProgressMode } = usePinInProgressSessions()
    const { keepUnreadSessionsVisible, setKeepUnreadSessionsVisible } = useKeepUnreadSessionsVisible()
    const { appBadgeEnabled, setAppBadgeEnabled } = useAppBadgePreference()
    const { openExternalLinksInNewTab, setOpenExternalLinksInNewTab } = useOpenExternalLinksInNewTab()
    const { preferences: sessionHeaderMetadata, setPreference: setSessionHeaderMetadata } = useSessionHeaderMetadata()
    const sessionHeaderOptions: ReadonlyArray<{ key: SessionHeaderMetadataKey; labelKey: string }> = [
        { key: 'showLabels', labelKey: 'settings.display.sessionHeader.showLabels' },
        { key: 'agent', labelKey: 'settings.display.sessionHeader.agent' },
        { key: 'project', labelKey: 'settings.display.sessionHeader.project' },
        { key: 'machine', labelKey: 'settings.display.sessionHeader.machine' },
        { key: 'lastActive', labelKey: 'settings.display.sessionHeader.lastActive' },
        { key: 'model', labelKey: 'settings.display.sessionHeader.model' },
        { key: 'reasoning', labelKey: 'settings.display.sessionHeader.reasoning' },
        { key: 'fastMode', labelKey: 'settings.display.sessionHeader.fastMode' },
        { key: 'createdAt', labelKey: 'settings.display.sessionHeader.createdAt' },
        { key: 'updatedAt', labelKey: 'settings.display.sessionHeader.updatedAt' },
        { key: 'worktree', labelKey: 'settings.display.sessionHeader.worktree' },
    ]

    return (
        <SettingsPageContent description={t('settings.display.description')}>
            <SettingsSection title={t('settings.display.appearance')}>
                <SettingsSegmentedControl
                    label={t('settings.display.appearanceMode')}
                    value={appearance}
                    paletteKey={`${colorScheme}:${colorTheme}`}
                    options={getAppearanceOptions().map((option) => ({ value: option.value, label: t(option.labelKey) }))}
                    onChange={setAppearance}
                />
                <ColorThemePicker value={colorTheme} onChange={setColorTheme} getColor={colors.getPickerValue} />
                <ThemeColorControls colors={colors} />
            </SettingsSection>

            <SettingsSection title={t('settings.display.typography')}>
                <FontSizePicker name="font-scale" label={t('settings.display.fontSize')} value={fontScale} options={getFontScaleOptions()} onChange={setFontScale}>
                    <span className="text-base">{t('settings.display.fontPreview')}</span>
                </FontSizePicker>
                <FontSizePicker name="terminal-font-size" label={t('settings.display.terminalFontSize')} value={terminalFontSize} options={getTerminalFontSizeOptions()} onChange={setTerminalFontSize}>
                    <code style={{ fontSize: terminalFontSize }}><span className="text-[var(--app-link)]">~/hapi $</span> git status</code>
                </FontSizePicker>
            </SettingsSection>

            <SettingsSection title={t('settings.display.sessions')}>
                <SessionPreviewLimitControl />
                <SettingsChoiceGroup
                    label={t('settings.display.pinInProgressSessions')}
                    description={t('settings.display.pinInProgressSessions.desc')}
                    value={pinInProgressMode}
                    columns={3}
                    options={[
                        { value: 'off', label: t('settings.display.pinInProgressMode.off') },
                        { value: 'jobs', label: t('settings.display.pinInProgressMode.jobs') },
                        { value: 'all', label: t('settings.display.pinInProgressMode.all') },
                    ]}
                    onChange={setPinInProgressMode}
                />
                <SettingsSwitch label={t('settings.display.keepUnreadSessionsVisible')} description={t('settings.display.keepUnreadSessionsVisible.desc')} checked={keepUnreadSessionsVisible} onChange={setKeepUnreadSessionsVisible} />
                <SettingsSwitch label={t('settings.display.appBadge')} description={t('settings.display.appBadge.desc')} checked={appBadgeEnabled} onChange={setAppBadgeEnabled} />
                <SmoothIndicatorsControl />
                <SettingsSegmentedControl
                    label={t('settings.display.sessionListStatus')}
                    description={t('settings.display.sessionListStatus.detailedDescription')}
                    value={sessionListStatusMode}
                    options={getSessionListStatusModeOptions().map((option) => ({ value: option.value, label: t(option.labelKey) }))}
                    onChange={setSessionListStatusMode}
                />
            </SettingsSection>

            <SettingsSection title={t('settings.display.sessionHeader')} description={t('settings.display.sessionHeader.description')}>
                {sessionHeaderOptions.map((option) => (
                    <SettingsSwitch
                        key={option.key}
                        label={t(option.labelKey)}
                        checked={sessionHeaderMetadata[option.key]}
                        onChange={(checked) => setSessionHeaderMetadata(option.key, checked)}
                    />
                ))}
            </SettingsSection>

            <SettingsSection title={t('settings.display.links')}>
                <SettingsSwitch
                    label={t('settings.display.openExternalLinksInNewTab')}
                    description={t('settings.display.openExternalLinksInNewTab.desc')}
                    checked={openExternalLinksInNewTab}
                    onChange={setOpenExternalLinksInNewTab}
                />
            </SettingsSection>
        </SettingsPageContent>
    )
}


function SmoothIndicatorsControl() {
    const { t } = useTranslation()
    const [smooth, setSmooth] = useState(() => isIndicatorSmoothingEnabled())
    return (
        <SettingsSwitch
            label={t('settings.display.smoothIndicators')}
            description={t('settings.display.smoothIndicators.desc')}
            checked={smooth}
            onChange={(checked) => {
                setIndicatorSmoothing(checked)
                setSmooth(checked)
            }}
        />
    )
}
