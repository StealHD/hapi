import type { MfaSession } from '@hapi/protocol/apiTypes'
import { deviceStorageKey, forgetDevice } from '@/lib/trustedDevice'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { resetAccountDocument } from '@/lib/accountStorage'
import { getTelegramWebApp, isTelegramEnvironment } from './useTelegram'
import type { AuthSource } from './useAuth'

const ACCESS_TOKEN_PREFIX = 'hapi_access_token::'
const PASSKEY_SESSION_PREFIX = 'hapi_passkey_session::'

function getTelegramInitData(): string | null {
    const tg = getTelegramWebApp()
    if (tg?.initData) {
        return tg.initData
    }

    // Fallback: check URL parameters (for testing or alternative flows)
    const query = new URLSearchParams(window.location.search)
    const tgWebAppData = query.get('tgWebAppData')
    if (tgWebAppData) {
        return tgWebAppData
    }

    const initData = query.get('initData')
    return initData || null
}

function getTokenFromUrlParams(): string | null {
    if (typeof window === 'undefined') return null
    const hash = new URLSearchParams(window.location.hash.slice(1))
    if (hash.has('token')) {
        return hash.get('token') || null
    }
    const query = new URLSearchParams(window.location.search)
    return query.get('token') || null
}

function getAccessTokenKey(baseUrl: string): string {
    return `${ACCESS_TOKEN_PREFIX}${baseUrl}`
}

function getPasskeySessionKey(baseUrl: string): string {
    return `${PASSKEY_SESSION_PREFIX}${baseUrl}`
}

function getStoredAccessToken(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function storeAccessToken(key: string, token: string): void {
    try {
        localStorage.setItem(key, token)
    } catch {
        // Ignore storage errors
    }
}

function clearStoredAccessToken(key: string): void {
    try {
        localStorage.removeItem(key)
    } catch {
        // Ignore storage errors
    }
}

export function useAuthSource(baseUrl: string): {
    authSource: AuthSource | null
    isLoading: boolean
    isTelegram: boolean
    setAccessToken: (token: string) => void
    setPasskeySession: (session: string) => void
    setDeviceSession: (session: MfaSession) => void
    clearAuth: () => void
} {
    // Changing Hub must hide the old source during the render preceding
    // the initialization effect. Never exchange an old key at a new origin.
    const [source, setSource] = useState<{ hub: string; auth: AuthSource | null }>({ hub: baseUrl, auth: null })
    const authSource = source.hub === baseUrl ? source.auth : null
    const setAuthSource = useCallback((auth: AuthSource | null) => setSource({ hub: baseUrl, auth }), [baseUrl])
    const [isLoading, setIsLoading] = useState(true)
    const [isTelegram, setIsTelegram] = useState(false)
    const retryCountRef = useRef(0)
    const ignoreLaunchCredentialsRef = useRef(false)
    const deviceKey = deviceStorageKey(baseUrl)
    const accessTokenKey = useMemo(() => getAccessTokenKey(baseUrl), [baseUrl])
    const passkeySessionKey = useMemo(() => getPasskeySessionKey(baseUrl), [baseUrl])

    useEffect(() => {
        function onStorage(event: StorageEvent) {
            if (event.key === deviceKey || event.key === accessTokenKey || event.key === passkeySessionKey || event.key === null) {
                resetAccountDocument()
            }
        }
        function onHashChange() {
            // Navigating to a sign-in link on the same page can skip a full load.
            if (new URLSearchParams(window.location.hash.slice(1)).get('token')) {
                window.location.reload()
            }
        }
        function onPageShow(event: PageTransitionEvent) {
            // Frozen pages can miss storage events while another account signs in.
            if (event.persisted) resetAccountDocument()
        }
        window.addEventListener('storage', onStorage)
        window.addEventListener('hashchange', onHashChange)
        window.addEventListener('pageshow', onPageShow)
        return () => {
            window.removeEventListener('storage', onStorage)
            window.removeEventListener('hashchange', onHashChange)
            window.removeEventListener('pageshow', onPageShow)
        }
    }, [deviceKey, accessTokenKey, passkeySessionKey])

    // Initialize auth source on mount, with retry for delayed Telegram initData
    useEffect(() => {
        retryCountRef.current = 0
        setAuthSource(null)
        setIsTelegram(false)
        setIsLoading(true)

        const telegramInitData = ignoreLaunchCredentialsRef.current ? null : getTelegramInitData()

        // Explicit sign-in links may select a different account. Otherwise
        // even a Mini App must use its local, revocable device credential.
        const urlToken = ignoreLaunchCredentialsRef.current ? null : getTokenFromUrlParams()
        const deviceId = getStoredAccessToken(deviceKey)
        if (deviceId && !urlToken) {
            setAuthSource({ type: 'device', deviceId })
            setIsTelegram(Boolean(telegramInitData))
            setIsLoading(false)
            return
        }
        if (telegramInitData) {
            // Telegram Mini App environment
            setAuthSource({ type: 'telegram', initData: telegramInitData })
            setIsTelegram(true)
            setIsLoading(false)
            return
        }

        // Never persist a launch token until the Hub has accepted it.
        if (urlToken) {
            setAuthSource({ type: 'accessToken', token: urlToken })
            setIsLoading(false)
            return
        }

        // Check for stored access token as fallback
        const storedToken = getStoredAccessToken(accessTokenKey)
        if (storedToken) {
            setAuthSource({ type: 'accessToken', token: storedToken })
            setIsLoading(false)
            return
        }

        // Then a previous passkey sign-in (stores no CLI token in the browser)
        const storedPasskeySession = getStoredAccessToken(passkeySessionKey)
        if (storedPasskeySession) {
            setAuthSource({ type: 'passkey', session: storedPasskeySession })
            setIsLoading(false)
            return
        }

        // Check if we're in a Telegram environment before polling
        if (ignoreLaunchCredentialsRef.current || !isTelegramEnvironment()) {
            // Plain browser - show login prompt immediately
            setIsLoading(false)
            return
        }

        // Telegram environment detected - poll for delayed initData
        // Telegram WebApp SDK may initialize slightly after page mount
        const maxRetries = 20
        const retryInterval = 250 // ms

        const interval = setInterval(() => {
            if (ignoreLaunchCredentialsRef.current) { clearInterval(interval); return }
            retryCountRef.current += 1
            const initData = getTelegramInitData()

            if (initData) {
                setAuthSource({ type: 'telegram', initData })
                setIsTelegram(true)
                setIsLoading(false)
                clearInterval(interval)
            } else if (retryCountRef.current >= maxRetries) {
                // Give up - show login prompt for browser access
                setIsLoading(false)
                clearInterval(interval)
            }
        }, retryInterval)

        return () => {
            clearInterval(interval)
        }
    }, [deviceKey, accessTokenKey, passkeySessionKey, setAuthSource])

    const setDeviceSession = useCallback((session: MfaSession) => {
        setAuthSource({ type: 'device', deviceId: session.deviceId, initial: session })
    }, [setAuthSource])

    const setAccessToken = useCallback((token: string) => {
        forgetDevice(baseUrl)
        storeAccessToken(accessTokenKey, token)
        clearStoredAccessToken(passkeySessionKey)
        setAuthSource({ type: 'accessToken', token })
    }, [baseUrl, accessTokenKey, passkeySessionKey, setAuthSource])

    const setPasskeySession = useCallback((session: string) => {
        // A stored access token would take precedence on the next load; drop it
        // so a stale/rotated token cannot shadow the passkey session.
        forgetDevice(baseUrl)
        clearStoredAccessToken(accessTokenKey)
        storeAccessToken(passkeySessionKey, session)
        setAuthSource({ type: 'passkey', session })
    }, [baseUrl, accessTokenKey, passkeySessionKey, setAuthSource])

    const clearAuth = useCallback(() => {
        // An explicit sign-out must not replay a launch credential on a new hub.
        forgetDevice(baseUrl)
        ignoreLaunchCredentialsRef.current = true
        setIsLoading(false)
        clearStoredAccessToken(accessTokenKey)
        clearStoredAccessToken(passkeySessionKey)
        setAuthSource(null)
    }, [baseUrl, accessTokenKey, passkeySessionKey, setAuthSource])

    return {
        authSource,
        isLoading,
        isTelegram,
        setAccessToken,
        setPasskeySession,
        setDeviceSession,
        clearAuth
    }
}
