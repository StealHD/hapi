import type { Machine } from '@/types/api'
import { getMachinePlatform } from '@/lib/machineHealth'
import { MachinePresence } from './MachinePresence'
import './machine-host-icon.css'

export function MachineHostIcon({ machine }: { machine?: Machine }) {
    const platform = getMachinePlatform(machine)
    const label = platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : null

    return (
        <span className="machine-host-icon" data-machine-platform={label ? platform : 'generic'}>
            {label ? (
                <span className="machine-host-logo" role="img" aria-label={label} title={label} />
            ) : (
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 14l3.4-8.2A2 2 0 0 1 7.2 4.5h9.6a2 2 0 0 1 1.8 1.3L22 14" />
                    <rect x="2" y="12" width="20" height="8" rx="2" />
                    <path d="M6 16h.01M10 16h.01" />
                </svg>
            )}
            <MachinePresence active={machine?.active} />
        </span>
    )
}
