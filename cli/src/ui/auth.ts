import { randomUUID } from 'node:crypto'
import { getAuthToken } from '@/api/auth'
import { updateSettings } from '@/persistence'

export async function authAndSetupMachineIfNeeded(): Promise<{
    token: string
    machineId: string
}> {
    const token = getAuthToken()

    const settings = await updateSettings((current) => {
        if (!current.machineId) {
            return {
                ...current,
                machineId: randomUUID()
            }
        }
        return current
    })

    if (!settings.machineId) {
        throw new Error('Failed to initialize machineId')
    }

    return { token, machineId: settings.machineId }
}

