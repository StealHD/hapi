// Probe only the public, unauthenticated entry page. Never send or log an
// invitation, trial marker, URL, exception, response body, or TLS material.
type Failure = 'timeout' | 'dns' | 'connection' | 'tls' | 'wrong_response' | 'address_drift' | 'cancelled'
const maxBody = 64 * 1024

function classify(error: unknown): Failure {
    let current = error
    for (let i = 0; i < 3 && current && typeof current === 'object'; ++i) {
        const cause = current as { code?: unknown; name?: unknown; cause?: unknown }
        const name = [cause.code, cause.name].filter(x => typeof x === 'string').join(' ')
        if (/timeout|timedout|aborterror/i.test(name)) return 'timeout'
        if (/ENOTFOUND|EAI_|DNS|UnknownHost|NameNotResolved/i.test(name)) return 'dns'
        if (/TLS|SSL|CERT|X509|SELF_SIGNED|UNABLE_TO_VERIFY|UNKNOWN_CA|INVALID_CA/i.test(name)) return 'tls'
        current = cause.cause
    }
    return 'connection'
}

async function checkPage(url: string, marker: string, signal: AbortSignal): Promise<Failure | 'ready'> {
    const response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: { 'Cache-Control': 'no-store', Accept: 'text/html' },
        signal,
        tls: { rejectUnauthorized: true }
    })
    const reader = response.body?.getReader()
    try {
        if (response.redirected || response.url !== url ||
            (response.status >= 300 && response.status < 400 && response.headers.has('location'))) return 'address_drift'
        if (response.status !== 200 || response.headers.get('x-hapi-trial') !== marker ||
            !reader || Number(response.headers.get('content-length')) > maxBody) return 'wrong_response'
        let size = 0, text = ''
        const decoder = new TextDecoder()
        while (!signal.aborted) {
            const { done, value } = await reader.read()
            if (done) return (text + decoder.decode()).includes('单会话验收') ? 'ready' : 'wrong_response'
            size += value.byteLength
            if (size > maxBody) return 'wrong_response'
            text += decoder.decode(value, { stream: true })
        }
        return 'cancelled'
    } finally {
        if (reader) void reader.cancel().catch(() => {})
    }
}

export async function verifyRelay(
    address: string, marker: string, active: () => boolean, log: (s: string) => void, timeoutMs: number
): Promise<boolean> {
    const deadline = performance.now() + Math.min(120_000, Math.max(0, Number.isFinite(timeoutMs) ? timeoutMs : 0))
    const remaining = () => Math.max(0, deadline - performance.now())
    let attempt = 0
    const end = (reason: Failure | 'ready') => {
        log('RELAY result=' + reason + ' attempts=' + attempt)
        return reason === 'ready'
    }
    const stopped = (): Failure | undefined => {
        try {
            return active() ? undefined : 'cancelled'
        } catch (error) {
            return (error as {code?: unknown} | null)?.code === 'address_drift' ? 'address_drift' : 'cancelled'
        }
    }
    let url: string
    try {
        const origin = new URL(address)
        if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' ||
            origin.search || origin.hash || !/^https:\/\/[^\\/?#@\s]+\/?$/i.test(address)) return end('address_drift')
        url = origin.origin + '/enter'
    } catch { return end('address_drift') }
    if (!marker || marker.trim() !== marker || marker.length > 256) return end('wrong_response')
    let last: Failure = 'timeout'
    while (remaining() > 0 && attempt < 40) {
        const stop = stopped()
        if (stop) return end(stop)
        attempt++
        const controller = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        let watcher: ReturnType<typeof setInterval> | undefined
        const stopProbe = new Promise<Failure>(resolve => {
            const abort = (reason: Failure) => {
                resolve(reason)
                controller.abort()
            }
            timer = setTimeout(() => abort('timeout'), Math.min(6500, remaining()))
            watcher = setInterval(() => {
                const reason = stopped()
                if (reason) abort(reason)
            }, 80)
        })
        let result: Failure | 'ready'
        try {
            result = await Promise.race([checkPage(url, marker, controller.signal), stopProbe])
        } catch (error) {
            result = classify(error)
        } finally {
            clearTimeout(timer)
            clearInterval(watcher)
        }
        const changed = stopped()
        if (changed) return end(changed)
        if (result === 'ready') return end(remaining() > 0 ? result : 'timeout')
        if (result === 'cancelled' || result === 'address_drift') return end(result)
        last = result
        log('RELAY attempt=' + attempt + ' reason=' + result)
        const until = Math.min(deadline, performance.now() + Math.min(3000, 300 * 2 ** (attempt - 1)))
        while (performance.now() < until) {
            const reason = stopped()
            if (reason) return end(reason)
            await new Promise<void>(resolve => setTimeout(resolve, Math.min(90, Math.max(1, until - performance.now()))))
        }
    }
    return end(last)
}
