import { useCallback, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { projectPathKey, workspaceAllowsDirectory } from '@hapi/protocol'
import { ApiError, apiErrorMessage, type ApiClient } from '@/api/client'
import { codexModelAdvertisesFastTier } from '@/components/AssistantChat/codexFastMode'
import {
    loadPreferredLaunchSettings,
    resolvePreferredLaunchSettings,
} from '@/components/NewSession/preferences'
import { useRecentPaths } from '@/hooks/useRecentPaths'
import { getCodexModelReasoningEfforts } from '@/lib/codexModelCapabilities'
import { queryKeys } from '@/lib/query-keys'
import { useTranslation } from '@/lib/use-translation'
import type { Machine } from '@/types/api'
import { useSpawnSession } from './mutations/useSpawnSession'

export type QuickProjectTarget = { machineId: string; directory: string }
export type QuickProjectAttempt =
    | { state: 'creating' }
    | { state: 'failed' | 'unconfirmed'; message: string }

export function getQuickProjectKey({ machineId, directory }: QuickProjectTarget): string {
    return JSON.stringify([machineId, projectPathKey(directory)])
}

export function quickProjectUnavailable(
    machine: Machine | undefined,
    directory: string
): 'newSession.quick.offline' | 'browse.noAuthorizedRootTitle' | 'newSession.directoryOutsideWorkspaceRoots' | null {
    if (!machine?.active) return 'newSession.quick.offline'
    if (machine.metadata?.workspaceRootsRestricted && !machine.metadata.workspaceRoots?.length) {
        return 'browse.noAuthorizedRootTitle'
    }
    if (!workspaceAllowsDirectory(machine.metadata, directory)) return 'newSession.directoryOutsideWorkspaceRoots'
    return null
}

export function useQuickProjectSession(
    api: ApiClient | null,
    machines: Record<string, Machine>,
    onCreated: (sessionId: string) => void
) {
    const { t } = useTranslation()
    const queryClient = useQueryClient()
    const { addRecentPath, setLastUsedMachineId } = useRecentPaths()
    const { spawnSession } = useSpawnSession(api)
    const [attempts, setAttempts] = useState<Record<string, QuickProjectAttempt>>({})
    const [pending, setPending] = useState(false)
    const inFlight = useRef(false)
    const unconfirmed = useRef(new Set<string>())

    const updateAttempt = useCallback((key: string, attempt: QuickProjectAttempt) => {
        if (attempt.state === 'unconfirmed') unconfirmed.current.add(key)
        setAttempts(current => ({ ...current, [key]: attempt }))
    }, [])

    const create = useCallback(async (target: QuickProjectTarget) => {
        const { machineId, directory } = target
        const key = getQuickProjectKey(target)
        if (!api || inFlight.current || unconfirmed.current.has(key)) return

        const unavailable = quickProjectUnavailable(machines[machineId], directory)
        if (unavailable) {
            updateAttempt(key, { state: 'failed', message: t(unavailable) })
            return
        }

        inFlight.current = true
        setPending(true)
        updateAttempt(key, { state: 'creating' })
        let spawnRequested = false
        try {
            const [settings, availability, paths, catalog] = await Promise.all([
                queryClient.fetchQuery({
                    queryKey: queryKeys.hubSettings,
                    queryFn: () => api.getHubSettings(),
                    staleTime: 30_000,
                    retry: false,
                }),
                queryClient.fetchQuery({
                    queryKey: queryKeys.machineAgentAvailability(machineId),
                    queryFn: () => api.getMachineAgentAvailability(machineId),
                    staleTime: 30_000,
                    retry: false,
                }),
                api.checkMachinePathsExists(machineId, [directory]),
                queryClient.fetchQuery({
                    queryKey: queryKeys.machineCodexModels(machineId),
                    queryFn: () => api.getMachineCodexModels(machineId),
                    staleTime: 30_000,
                    retry: false,
                }).catch(() => null),
            ])
            if (!availability.agents.some(agent => agent.agent === 'codex' && agent.available)) {
                updateAttempt(key, { state: 'failed', message: t('newSession.agentUnavailable') })
                return
            }
            if (paths.outsideWorkspaceRoots?.includes(directory)) {
                updateAttempt(key, { state: 'failed', message: t('newSession.directoryOutsideWorkspaceRoots') })
                return
            }
            if (paths.exists[directory] !== true) {
                updateAttempt(key, { state: 'failed', message: t('newSession.quick.directoryMissing') })
                return
            }

            const defaults = settings.peerSpawnDefaults
            const launch = resolvePreferredLaunchSettings('codex', loadPreferredLaunchSettings(machineId, 'codex'), defaults?.permissionMode)
            const models = catalog?.success === false ? undefined : catalog?.models
            const configuredModel = defaults?.models.codex?.trim() || undefined
            const model = configuredModel && models && !models.some(candidate => candidate.id === configuredModel)
                ? undefined
                : configuredModel
            const supportedEfforts = getCodexModelReasoningEfforts(models ?? [], model)
            const modelReasoningEffort = launch.modelReasoningEffort !== 'default'
                && (!supportedEfforts || supportedEfforts.includes(launch.modelReasoningEffort))
                ? launch.modelReasoningEffort : undefined
            const serviceTier = codexModelAdvertisesFastTier(model, models ?? []) ? launch.serviceTier ?? 'standard' : undefined

            spawnRequested = true
            const result = await spawnSession({
                machineId,
                directory,
                agent: 'codex',
                model,
                modelReasoningEffort,
                permissionMode: launch.permissionMode,
                serviceTier,
                sessionType: 'simple',
                approvedNewDirectoryCreation: false,
            })
            if (result.type === 'error') {
                if (result.childStarted !== false && !result.code) {
                    updateAttempt(key, { state: 'unconfirmed', message: t('newSession.quick.unconfirmed', { detail: result.message }) })
                    return
                }
                const label = {
                    outside_workspace_roots: 'newSession.directoryOutsideWorkspaceRoots',
                    directory_missing: 'newSession.quick.directoryMissing',
                    agent_unavailable: 'newSession.agentUnavailable',
                    runner_upgrade_required: 'newSession.runnerUpgradeRequired',
                } as const
                updateAttempt(key, { state: 'failed', message: result.code ? t(label[result.code]) : result.message })
                return
            }

            setAttempts(current => {
                const next = { ...current }
                delete next[key]
                return next
            })
            setLastUsedMachineId(machineId)
            addRecentPath(machineId, directory)
            onCreated(result.sessionId)
        } catch (error) {
            const detail = apiErrorMessage(error, t('dialog.error.default'))
            const uncertain = spawnRequested && (!(error instanceof ApiError) || error.status >= 500)
            updateAttempt(key, uncertain
                ? { state: 'unconfirmed', message: t('newSession.quick.unconfirmed', { detail }) }
                : { state: 'failed', message: detail })
            if (uncertain) void queryClient.invalidateQueries({ queryKey: queryKeys.sessions })
        } finally {
            inFlight.current = false
            setPending(false)
        }
    }, [api, machines, t, queryClient, spawnSession, setLastUsedMachineId, addRecentPath, onCreated, updateAttempt])

    return { create, attempts, pending }
}
