import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { AssistantRuntimeProvider } from '@assistant-ui/react'
import { HappyComposer } from '../src/components/AssistantChat/HappyComposer'
import { useHappyRuntime } from '../src/lib/assistant-runtime'
import { I18nProvider } from '../src/lib/i18n-context'
import type { CodexCollaborationMode, PermissionMode, Session } from '../src/types/api'
import '../src/index.css'

const session = { id: 'fast-theme-fixture', active: true, thinking: false } as Session

function Fixture() {
    const [serviceTier, setServiceTier] = useState<string | null>('fast')
    const [model, setModel] = useState<string | null>('gpt-5.6')
    const [effort, setEffort] = useState<string | null>('high')
    const [permission, setPermission] = useState<PermissionMode>('default')
    const [collaboration, setCollaboration] = useState<CodexCollaborationMode>('default')
    const runtime = useHappyRuntime({ session, blocks: [], messagesVersion: 0, historyVersion: 0,
        isSending: false, isRunning: false, onSendMessage: () => {}, onAbort: async () => {} })
    return <AssistantRuntimeProvider runtime={runtime}>
        <main className="mx-auto flex min-h-dvh max-w-3xl flex-col justify-end">
            <HappyComposer agentFlavor="codex" active phoneLayout
                contextSize={90_000} contextWindow={258_000} contextCacheRead={86_000}
                collaborationMode={collaboration} onCollaborationModeChange={setCollaboration}
                onScratchlistToggle={() => {}}
                model={model} onModelChange={next => setModel(typeof next === 'object' ? next?.modelId ?? null : next)}
                modelReasoningEffort={effort} onModelReasoningEffortChange={setEffort}
                permissionMode={permission} onPermissionModeChange={setPermission}
                serviceTier={serviceTier} onServiceTierChange={setServiceTier}
                availableModelOptions={[
                    { value: 'gpt-5.6', label: 'GPT-5.6' },
                    { value: 'long', label: 'Long model display name for a narrow toolbar' }
                ]} />
        </main>
    </AssistantRuntimeProvider>
}

createRoot(document.getElementById('root')!).render(<I18nProvider><Fixture /></I18nProvider>)
