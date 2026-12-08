import { AsyncLocalStorage } from 'node:async_hooks'

// Preserve the authenticated caller across async HTTP handlers, including
// indirect machine dispatch through a session's client-supplied metadata.
export const requestNamespace = new AsyncLocalStorage<string>()
